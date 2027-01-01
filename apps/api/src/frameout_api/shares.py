"""Owner-managed film links. Only an explicit export and selected stills enter a share."""

from __future__ import annotations

import logging
import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import BinaryIO

from sqlalchemy import JSON, ForeignKey, String, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker
from starlette.datastructures import FormData, UploadFile

from .limits import optional_limit
from .store import Base, StoreError
from .video_store import VideoStore

MIB = 1024 * 1024
MAX_UPLOAD = 300 * MIB
MAX_FILM_MIB = 250
MAX_STILL = 2 * MIB
MAX_BOARDS = 12
MAX_CHARACTERS = 8
MAX_DAYS = 36_500


def _now() -> datetime:
    return datetime.now(UTC)


def lifetime(form: FormData, maximum: int | None) -> int | None:
    fields = form.getlist("expires_in_days")
    if not fields:
        return maximum
    days = fields[0]
    limit = maximum or MAX_DAYS
    if (
        len(fields) != 1
        or not isinstance(days, str)
        or not days.isascii()
        or not days.isdecimal()
        or len(days) > 5
        or not 1 <= int(days) <= limit
    ):
        raise StoreError(422, "SHARE_LIFETIME", f"分享有效期应在 1 到 {limit} 天之间")
    return int(days)


class FilmShare(Base):
    __tablename__ = "film_shares"
    token: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    folder: Mapped[str] = mapped_column(String(32))
    title: Mapped[str] = mapped_column(String(100))
    description: Mapped[str] = mapped_column(String(1000))
    created_at: Mapped[datetime]
    expires_at: Mapped[datetime | None]
    # Part zero is always the film, followed by JPEG boards, then JPEG characters.
    sizes: Mapped[list[int]] = mapped_column(JSON)
    boards: Mapped[int]
    revoked: Mapped[bool] = mapped_column(default=False)

    # Record the upload destination and one bit per file. Older rows have neither.
    storage_id: Mapped[str | None] = mapped_column(String(64))
    remaining_parts: Mapped[int | None]

    @property
    def expired(self) -> bool:
        return self.expires_at is not None and self.expires_at.replace(tzinfo=UTC) <= _now()


@dataclass
class Submission:
    title: str
    description: str
    files: list[BinaryIO]
    sizes: list[int]
    boards: int


def submission(form: FormData, max_film_bytes: int) -> Submission:
    title, description = form.get("title"), form.get("description", "")
    if not isinstance(title, str) or not title.strip() or len(title) > 100:
        raise StoreError(400, "BAD_TITLE", "请输入 1 到 100 字的标题")
    if not isinstance(description, str) or len(description) > 1000:
        raise StoreError(400, "BAD_DESCRIPTION", "简介不能超过 1000 字")
    films = form.getlist("film")
    boards = form.getlist("board")
    characters = form.getlist("character")
    if len(films) != 1 or len(boards) > MAX_BOARDS or len(characters) > MAX_CHARACTERS:
        raise StoreError(400, "BAD_PARTS", "需一部成片，最多 12 张分镜图和 8 张角色图")
    files: list[BinaryIO] = []
    sizes: list[int] = []
    for i, item in enumerate(films + boards + characters):
        if not isinstance(item, UploadFile) or not item.size:
            raise StoreError(400, "BAD_FILE", "分享文件为空")
        if i == 0 and item.size > max_film_bytes:
            raise StoreError(413, "SHARE_TOO_LARGE", f"成片最多 {max_film_bytes // MIB} MiB")
        if i and item.size > MAX_STILL:
            raise StoreError(413, "SHARE_TOO_LARGE", "每张图最多 2 MiB")
        signature = item.file.read(12)
        item.file.seek(0)
        if i == 0 and (item.content_type != "video/mp4" or signature[4:8] != b"ftyp"):
            raise StoreError(400, "BAD_FILM", "请选择 MP4 成片")
        if i and (item.content_type != "image/jpeg" or not signature.startswith(b"\xff\xd8\xff")):
            raise StoreError(400, "BAD_PICTURE", "分镜和角色图需为 JPEG")
        files.append(item.file)
        sizes.append(item.size)
    return Submission(title.strip(), description.strip(), files, sizes, len(boards))


def missing() -> StoreError:
    return StoreError(404, "NO_SHARE", "分享已撤回或链接无效")


class Shares:
    def __init__(self, session: sessionmaker[Session], storage: VideoStore) -> None:
        self.session = session
        self.storage = storage
        self.max_days = optional_limit("FRAMEOUT_FILM_SHARE_MAX_DAYS", MAX_DAYS)
        size = optional_limit("FRAMEOUT_FILM_SHARE_MAX_MIB", MAX_FILM_MIB)
        self.max_film_bytes = (size or MAX_FILM_MIB) * MIB

    def _clean(self, folder: str, parts: int) -> int:
        removed = 0
        for index in range(parts.bit_length()):
            if not parts & (1 << index):
                continue
            try:
                self.storage.delete(f"{folder}/{index}")
                removed |= 1 << index
            except StoreError:
                # Revocation is already durable. Log only the object key, never the link.
                logging.getLogger(__name__).warning("分享文件清理失败 %s/%d", folder, index)

        return removed

    def create(self, owner: int, form: FormData) -> FilmShare:
        days = lifetime(form, self.max_days)
        data = submission(form, self.max_film_bytes)
        folder = secrets.token_hex(16)
        share = FilmShare(
            token=secrets.token_urlsafe(24),
            folder=folder,
            owner=owner,
            title=data.title,
            description=data.description,
            sizes=data.sizes,
            boards=data.boards,
            storage_id=self.storage.storage_id(),
            remaining_parts=(1 << len(data.files)) - 1,
        )
        uploaded = 0
        try:
            for i, file in enumerate(data.files):
                self.storage.put(f"{folder}/{i}", file, "image/jpeg" if i else "video/mp4")
                uploaded += 1
            # Start the clock after the private upload has completed.
            share.created_at = _now()
            if days is not None:
                share.expires_at = share.created_at + timedelta(days=days)
            with self.session.begin() as db:
                db.add(share)
                db.flush()
                db.expunge(share)
        except Exception:
            self._clean(folder, (1 << uploaded) - 1)
            raise
        return share

    def mine(self, owner: int) -> list[FilmShare]:
        with self.session() as db:
            return list(
                db.scalars(
                    select(FilmShare)
                    .where(FilmShare.owner == owner, FilmShare.revoked.is_(False))
                    .order_by(FilmShare.created_at.desc())
                )
            )

    def shared(self, token: str) -> FilmShare:
        with self.session() as db:
            share = db.get(FilmShare, token)
            if not share or share.revoked or share.expired:
                raise missing()
            return share

    def revoke(self, owner: int, token: str) -> Callable[[], None]:
        with self.session.begin() as db:
            first = db.scalar(
                update(FilmShare)
                .where(
                    FilmShare.token == token,
                    FilmShare.owner == owner,
                    FilmShare.revoked.is_(False),
                )
                .values(revoked=True)
                .returning(FilmShare.token)
            )
            if first is None:
                share = db.get(FilmShare, token)
                if not share or share.owner != owner:
                    raise missing()
                if share.storage_id is None:
                    # Without the original destination, a repeated DELETE could hit a new bucket.
                    return lambda: None
        # Commit revocation before cleanup. A crash cannot lose the list of pending parts.
        return lambda: self._after_revoke(token)

    def _after_revoke(self, token: str) -> None:
        try:
            self.clean_revoked(token, allow_legacy=True)
        except SQLAlchemyError:
            logging.getLogger(__name__).warning("无法确认分享文件清理进度，请稍后重试")

    def clean_revoked(self, token: str, *, allow_legacy: bool = False) -> None:
        with self.session() as db:
            share = db.get(FilmShare, token)
            if not share or not share.revoked:
                return
            folder, count = share.folder, len(share.sizes)
            parts, target = share.remaining_parts, share.storage_id
        if (
            not re.fullmatch("[0-9a-f]{32}", folder)
            or not 1 <= count <= 1 + MAX_BOARDS + MAX_CHARACTERS
        ):
            return
        if parts is None and target is None and allow_legacy:
            # Old links retain the original one-off behavior. Never batch-delete unbound rows.
            self._clean(folder, (1 << count) - 1)
            return
        if not parts or parts < 0 or parts.bit_length() > count or not target:
            return
        if target != self.storage.storage_id():
            logging.getLogger(__name__).warning("分享存储配置已变更，待恢复原配置后清理")
            return
        removed = self._clean(folder, parts)
        if removed:
            # Concurrent retries must never put a successfully removed part back in the queue.
            with self.session.begin() as db:
                db.execute(
                    update(FilmShare)
                    .where(
                        FilmShare.token == token,
                        FilmShare.folder == folder,
                        FilmShare.storage_id == target,
                        FilmShare.revoked.is_(True),
                    )
                    .values(remaining_parts=FilmShare.remaining_parts.bitwise_and(~removed))
                )
