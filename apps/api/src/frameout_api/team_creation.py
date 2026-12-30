"""Keep a team's creation and its retry record in one transaction."""

import secrets
from datetime import UTC, datetime

from sqlalchemy import ForeignKey, String, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from .store import Base, StoreError, User
from .team_assignments import Member


class Team(Base):
    __tablename__ = "teams"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    name: Mapped[str] = mapped_column(String(40))
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class TeamCreation(Base):
    __tablename__ = "team_creations"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"))
    name: Mapped[str] = mapped_column(String(40))


def create_team(db: Session, user_id: int, name: str, request_id: str | None) -> str:
    name = name.strip()[:40]
    if not name:
        raise StoreError(422, "EMPTY_TEAM_NAME", "请填写团队名称")
    if request_id is not None:
        # A first request has no receipt to lock. Order workers on the same creator
        # before checking, including SQLite where SELECT FOR UPDATE is ignored.
        if db.get_bind().dialect.name == "sqlite":
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        else:
            db.execute(select(User.id).where(User.id == user_id).with_for_update())
        previous = db.get(TeamCreation, (user_id, request_id))
        if previous:
            if previous.name != name:
                raise StoreError(
                    409, "TEAM_REQUEST_CHANGED", "请求编号已用于其他团队，请核对后再试"
                )
            return previous.team_id

    team = Team(id=secrets.token_hex(8), name=name, created_by=user_id)
    db.add(team)
    db.flush()
    db.add(Member(team_id=team.id, user_id=user_id, role="owner", can_publish=True))
    if request_id is not None:
        db.add(TeamCreation(user_id=user_id, request_id=request_id, team_id=team.id, name=name))
    return team.id
