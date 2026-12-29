"""站内通知和触发事件同事务写入。取列表时按当前权限过滤，消息不保存画布内容。"""

from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import ForeignKey, String, delete, func, select, update
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, StoreError
from .team_series import Permission, Series, require_member, visible_links


class Notice(Base):
    __tablename__ = "team_notices"
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    recipient: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    actor: Mapped[int] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(String(100))
    version: Mapped[int]
    episode_id: Mapped[str | None] = mapped_column(String(16))
    number: Mapped[int | None]
    at_ms: Mapped[int | None]
    seen: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class NoticeOut(BaseModel):
    id: int
    actor: int
    kind: str
    label: str
    version: int
    episode_id: str | None
    number: int | None
    at_ms: int | None
    seen: bool
    created_at: datetime


class Inbox(BaseModel):
    items: list[NoticeOut]
    unread: int


def notify(
    db: Session,
    team: str,
    user: int,
    recipients: set[int],
    kind: str,
    label: str,
    version: int,
    episode: str | None = None,
    number: int | None = None,
    at_ms: int | None = None,
) -> None:
    for recipient in recipients - {user}:
        db.add(
            Notice(
                team_id=team,
                recipient=recipient,
                actor=user,
                kind=kind,
                label=label[:100],
                version=version,
                episode_id=episode,
                number=number,
                at_ms=at_ms,
            )
        )


def forget_team(db: Session, team: str, user: int) -> None:
    db.execute(delete(Notice).where(Notice.team_id == team, Notice.recipient == user))
    # An old permissions form must not regrant access if the same person later rejoins.
    db.execute(
        update(Series)
        .where(
            Series.team_id == team,
            Series.id.in_(select(Permission.series_id).where(Permission.user_id == user)),
        )
        .values(revision=Series.revision + 1)
    )
    db.execute(
        delete(Permission).where(
            Permission.user_id == user,
            Permission.series_id.in_(select(Series.id).where(Series.team_id == team)),
        )
    )


class Notices:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    def inbox(self, team: str, user: int, mark: int | None = None) -> Inbox:
        with self.session.begin() as db:
            actor = require_member(db, team, user)
            blocked = [ep for ep, sid in visible_links(db, actor).items() if not sid]
            visible = (
                (Notice.team_id == team)
                & (Notice.recipient == user)
                & (Notice.episode_id.is_(None) | Notice.episode_id.not_in(blocked))
            )
            if mark is not None:
                if mark:
                    changed = db.scalar(
                        update(Notice)
                        .where(visible, Notice.id == mark)
                        .values(seen=True)
                        .returning(Notice.id)
                    )
                    if not changed:
                        raise StoreError(404, "NO_NOTICE", "通知不存在")
                else:
                    db.execute(
                        update(Notice).where(visible, Notice.seen.is_(False)).values(seen=True)
                    )
            unread = db.scalar(
                select(func.count()).select_from(Notice).where(visible, Notice.seen.is_(False))
            )
            rows = db.scalars(
                select(Notice).where(visible).order_by(Notice.seen, Notice.id.desc()).limit(100)
            )
            items = []
            for row in rows:
                note = NoticeOut.model_validate(row, from_attributes=True)
                note.created_at = note.created_at.replace(tzinfo=UTC)
                items.append(note)
            return Inbox(items=items, unread=unread or 0)
