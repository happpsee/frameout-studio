"""Team membership, series grants and active assignments share one revocation lifecycle."""

import hashlib
import secrets

from sqlalchemy import Boolean, ForeignKey, String, delete, select, true, update
from sqlalchemy.orm import Mapped, Session, declared_attr, mapped_column

from .store import Base, StoreError


class Member(Base):
    __tablename__ = "team_members"
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(10), default="member")  # owner | member
    can_publish: Mapped[bool] = mapped_column(Boolean, default=False)
    nonce: Mapped[str | None] = mapped_column(String(32), default=lambda: secrets.token_hex(16))

    @property
    def membership_id(self) -> str:
        # Pre-upgrade rows have no nonce. Keep a stable ID for this membership only.
        return (
            self.nonce or hashlib.sha256(f"{self.team_id}:{self.user_id}".encode()).hexdigest()[:32]
        )

    def check_membership(self, expected: str | None) -> None:
        # Called under the team lock; older clients omit the membership ID.
        if expected is not None and expected != self.membership_id:
            raise StoreError(409, "MEMBERSHIP_CHANGED", "成员已变更，请刷新后重新核对")


class Series(Base):
    __tablename__ = "team_series"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    title: Mapped[str] = mapped_column(String(80))
    revision: Mapped[int] = mapped_column(default=1)


class Permission(Base):
    # A row grants view access. Editing and delivery are independent options.
    __tablename__ = "team_series_permissions"
    series_id: Mapped[str] = mapped_column(ForeignKey("team_series.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    edit: Mapped[bool]
    deliver: Mapped[bool]


class Episode(Base):
    __tablename__ = "team_episodes"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    title: Mapped[str] = mapped_column(String(80))
    editor_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))


class Shot(Base):
    __tablename__ = "team_shots"
    episode_id: Mapped[str] = mapped_column(ForeignKey("team_episodes.id"), primary_key=True)
    number: Mapped[int] = mapped_column(primary_key=True)
    assignee_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    # Keep the original non-null FK on old databases. Only a fresh assignment reactivates it.
    assignment_active: Mapped[bool] = mapped_column(server_default=true())
    version: Mapped[int] = mapped_column(default=0)
    status: Mapped[str] = mapped_column(String(12), default="assigned")
    revision: Mapped[int] = mapped_column(nullable=False)

    @property
    def assignee(self) -> int | None:
        return self.assignee_id if self.assignment_active else None

    @declared_attr.directive
    def __mapper_args__(cls) -> dict[str, object]:
        return {"version_id_col": cls.revision}


def clear_assignments(db: Session, team: str, user: int) -> None:
    """Called under the team lock. Invalidate uploads even if the artist is reassigned later."""
    db.execute(
        update(Episode)
        .where(Episode.team_id == team, Episode.editor_id == user)
        .values(editor_id=None)
    )
    db.execute(
        update(Shot)
        .where(
            Shot.episode_id.in_(select(Episode.id).where(Episode.team_id == team)),
            Shot.assignee_id == user,
            Shot.assignment_active,
        )
        .values(assignment_active=False, revision=Shot.revision + 1)
    )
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


def add_member(db: Session, team: str, user: int) -> None:
    # Earlier versions left assignments behind when a member departed.
    clear_assignments(db, team, user)
    db.add(Member(team_id=team, user_id=user))
