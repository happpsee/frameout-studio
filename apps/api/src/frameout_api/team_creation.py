"""Keep a team's creation and its retry record in one transaction."""

import secrets
from datetime import UTC, datetime

from sqlalchemy import ForeignKey, String, func, select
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


def create_team(
    db: Session, user_id: int, name: str, request_id: str | None, limit: int | None
) -> str:
    name = name.strip()[:40]
    if not name:
        raise StoreError(422, "EMPTY_TEAM_NAME", "请填写团队名称")
    if request_id is not None or limit is not None:
        # Order even unnumbered requests on the same creator before counting.
        # SQLite ignores SELECT FOR UPDATE, so take its writer lock first.
        if db.get_bind().dialect.name == "sqlite":
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        else:
            db.execute(select(User.id).where(User.id == user_id).with_for_update())
    if request_id is not None:
        previous = db.get(TeamCreation, (user_id, request_id))
        if previous:
            if previous.name != name:
                raise StoreError(
                    409, "TEAM_REQUEST_CHANGED", "请求编号已用于其他团队，请核对后再试"
                )
            return previous.team_id

    # An existing creation remains retrievable even when the limit has since fallen.
    if limit == 0:
        raise StoreError(
            409, "TEAM_CREATION_LIMIT", "本站已暂停新建团队，仍可使用已有团队或受邀加入"
        )
    if limit is not None:
        owned = db.scalar(select(func.count()).select_from(Team).where(Team.created_by == user_id))
        if (owned or 0) >= limit:
            raise StoreError(
                409,
                "TEAM_CREATION_LIMIT",
                f"每个账号最多创建 {limit} 个团队，仍可使用已有团队或受邀加入",
            )

    team = Team(id=secrets.token_hex(8), name=name, created_by=user_id)
    db.add(team)
    db.flush()
    db.add(Member(team_id=team.id, user_id=user_id, role="owner", can_publish=True))
    if request_id is not None:
        db.add(TeamCreation(user_id=user_id, request_id=request_id, team_id=team.id, name=name))
    return team.id
