"""团队资产库：成员发布的人物、物品、场景、风格，每次发布是一个新版本，旧版本不能改。

一个版本是一份完整的资产（名字、别名、设定、造型和每个造型的图片），连同谁、何时发布。
图片按内容的 SHA-256 存一次，团队成员只能读取所在团队上传的图片。
"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import ForeignKey, Integer, String, Text, func, select
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, StoreError, User
from .team_media import MAX_MEDIA_BYTES, TeamPictures
from .team_notices import notify
from .teams import NOT_FOUND, Member, lock_team

HASH = re.compile(r"^[0-9a-f]{64}$")


class TeamAsset(Base):
    __tablename__ = "team_assets"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class AssetVersion(Base):
    __tablename__ = "team_asset_versions"
    id: Mapped[int] = mapped_column(primary_key=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("team_assets.id"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    content: Mapped[str] = mapped_column(Text)  # the asset as JSON, never changed
    published_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    published_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class TeamMedia(Base):
    """A picture a team's versions may use: uploaded by a member who can publish."""

    __tablename__ = "team_media"
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), primary_key=True)
    hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    content_type: Mapped[str] = mapped_column(String(60))


@dataclass
class VersionView:
    asset_id: str
    number: int
    content: dict[str, object]
    published_by: str
    published_at: datetime


def media_of(content: dict[str, object]) -> set[str]:
    looks = content.get("looks", [])
    assert isinstance(looks, list)
    return {image["hash"] for look in looks for image in look["images"]}


class TeamLibrary:
    def __init__(self, session: sessionmaker[Session], media_dir: Path) -> None:
        self.session = session
        self.pictures = TeamPictures(media_dir)

    def _member(self, db: Session, team_id: str, user_id: int, publish: bool = False) -> None:
        member = db.get(Member, (team_id, user_id))
        if not member:
            raise NOT_FOUND
        if publish and not member.can_publish:
            raise StoreError(403, "NO_PUBLISH", "团队创建者还没给你开“能发布”")

    def _view(self, version: AssetVersion, email: str | None) -> VersionView:
        return VersionView(
            asset_id=version.asset_id,
            number=version.number,
            content=json.loads(version.content),
            published_by=email or "",
            # SQLite keeps no time zone; every time here was written in UTC.
            published_at=version.published_at.replace(tzinfo=UTC),
        )

    def put_media(self, team_id: str, user_id: int, digest: str, data: bytes, kind: str) -> None:
        if not HASH.fullmatch(digest) or hashlib.sha256(data).hexdigest() != digest:
            raise StoreError(400, "BAD_MEDIA", "图片内容和它的校验值对不上")
        if len(data) > MAX_MEDIA_BYTES or not kind.startswith("image/"):
            raise StoreError(400, "BAD_MEDIA", "只能发布 20MB 以内的图片")
        with self.session() as db:
            self._member(db, team_id, user_id, publish=True)
        # Avoid holding a DB connection during object storage I/O. Recheck before granting access.
        self.pictures.put(digest, data, kind)
        with self.session.begin() as db:
            lock_team(db, team_id)
            self._member(db, team_id, user_id, publish=True)
            if not db.get(TeamMedia, (team_id, digest)):
                db.add(TeamMedia(team_id=team_id, hash=digest, content_type=kind[:60]))

    def media_access(self, team_id: str, user_id: int, digest: str) -> tuple[str | None, str]:
        with self.session() as db:
            self._member(db, team_id, user_id)
            row = db.get(TeamMedia, (team_id, digest))
            if not row or not HASH.fullmatch(digest):
                raise StoreError(404, "NO_MEDIA", "没有这张图片")
            kind = row.content_type
        return self.pictures.link(digest, kind), kind

    def publish(
        self, team_id: str, user_id: int, asset_id: str | None, content: dict[str, object]
    ) -> VersionView:
        """A new version of `asset_id`, or the first version of a new team asset."""
        with self.session.begin() as db:
            # Permission changes and the next version number share the same write order.
            lock_team(db, team_id)
            self._member(db, team_id, user_id, publish=True)
            images = media_of(content)
            if images:
                known = db.scalars(
                    select(TeamMedia.hash).where(
                        TeamMedia.team_id == team_id, TeamMedia.hash.in_(images)
                    )
                )
                missing = sorted(images.difference(known))
                if missing:
                    raise StoreError(409, "MISSING_MEDIA", ",".join(missing))
            if asset_id:
                asset = db.get(TeamAsset, asset_id)
                if not asset or asset.team_id != team_id:
                    raise StoreError(404, "NO_ASSET", "团队资产库里没有这个资产")
            else:
                asset = TeamAsset(id=secrets.token_hex(8), team_id=team_id)
                db.add(asset)
                db.flush()
            last = db.scalar(
                select(func.max(AssetVersion.number)).where(AssetVersion.asset_id == asset.id)
            )
            version = AssetVersion(
                asset_id=asset.id,
                number=(last or 0) + 1,
                content=json.dumps(content, ensure_ascii=False),
                published_by=user_id,
            )
            db.add(version)
            db.flush()
            if last:
                users = set(db.scalars(select(Member.user_id).where(Member.team_id == team_id)))
                notify(
                    db,
                    team_id,
                    user_id,
                    users,
                    "asset",
                    str(content.get("name", "")),
                    version.number,
                )
            email = db.scalar(select(User.email).where(User.id == user_id))
            return self._view(version, email)

    def latest(self, team_id: str, user_id: int) -> list[VersionView]:
        """Each asset of the team at its newest version."""
        with self.session() as db:
            self._member(db, team_id, user_id)
            # Earlier writers could commit the same number twice. Keep both in history,
            # and consistently use the larger id as the current version.
            ranked = (
                select(
                    AssetVersion.id,
                    func.row_number()
                    .over(
                        partition_by=AssetVersion.asset_id,
                        order_by=(AssetVersion.number.desc(), AssetVersion.id.desc()),
                    )
                    .label("position"),
                )
                .join(TeamAsset, TeamAsset.id == AssetVersion.asset_id)
                .where(TeamAsset.team_id == team_id)
                .subquery()
            )
            rows = db.execute(
                select(AssetVersion, User.email)
                .join(ranked, ranked.c.id == AssetVersion.id)
                .outerjoin(User, User.id == AssetVersion.published_by)
                .where(ranked.c.position == 1)
                .order_by(AssetVersion.published_at.desc(), AssetVersion.id.desc())
            )
            return [self._view(version, email) for version, email in rows]

    def versions(self, team_id: str, user_id: int, asset_id: str) -> list[VersionView]:
        with self.session() as db:
            self._member(db, team_id, user_id)
            asset = db.get(TeamAsset, asset_id)
            if not asset or asset.team_id != team_id:
                raise StoreError(404, "NO_ASSET", "团队资产库里没有这个资产")
            rows = db.execute(
                select(AssetVersion, User.email)
                .outerjoin(User, User.id == AssetVersion.published_by)
                .where(AssetVersion.asset_id == asset_id)
                .order_by(AssetVersion.number.desc(), AssetVersion.id.desc())
            )
            return [self._view(version, email) for version, email in rows]
