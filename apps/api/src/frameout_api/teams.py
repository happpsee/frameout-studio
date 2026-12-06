"""团队：成员共享一个资产库，每个人的项目和画布仍然只属于自己。

创建者管理团队：按邮箱邀请成员、移除成员、给成员开关"能发布"（往团队资产库发新版本）。
邀请的邮箱已经注册就直接加入；还没注册的先记下，那个邮箱注册时自动加入。
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import Boolean, ForeignKey, String, select
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, StoreError, User

MAX_MEMBERS = 50


class Team(Base):
    __tablename__ = "teams"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    name: Mapped[str] = mapped_column(String(40))
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class Member(Base):
    __tablename__ = "team_members"
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(10), default="member")  # owner | member
    can_publish: Mapped[bool] = mapped_column(Boolean, default=False)


class Invite(Base):
    """一个还没注册的邮箱：注册时自动加入。"""

    __tablename__ = "team_invites"
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    invited_by: Mapped[int] = mapped_column(ForeignKey("users.id"))


@dataclass
class MemberView:
    user_id: int
    email: str
    role: str
    can_publish: bool


@dataclass
class TeamView:
    id: str
    name: str
    role: str
    can_publish: bool
    members: list[MemberView]
    invites: list[tuple[int, str]]


NOT_FOUND = StoreError(404, "NO_TEAM", "没有这个团队，或者你不在这个团队里")
OWNER_ONLY = StoreError(403, "OWNER_ONLY", "只有团队创建者可以这样做")


class Teams:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    def _member(self, db: Session, team_id: str, user_id: int) -> Member:
        member = db.get(Member, (team_id, user_id))
        if not member:
            raise NOT_FOUND
        return member

    def _owner(self, db: Session, team_id: str, user_id: int) -> None:
        if self._member(db, team_id, user_id).role != "owner":
            raise OWNER_ONLY

    def mine(self, user_id: int) -> list[tuple[Team, Member]]:
        with self.session() as db:
            rows = db.execute(
                select(Team, Member)
                .join(Member, Member.team_id == Team.id)
                .where(Member.user_id == user_id)
                .order_by(Team.created_at)
            )
            return [(team, member) for team, member in rows]

    def create(self, user_id: int, name: str) -> str:
        with self.session.begin() as db:
            team = Team(id=secrets.token_hex(8), name=name.strip()[:40], created_by=user_id)
            db.add(team)
            db.flush()
            db.add(Member(team_id=team.id, user_id=user_id, role="owner", can_publish=True))
            return team.id

    def view(self, team_id: str, user_id: int) -> TeamView:
        with self.session() as db:
            me = self._member(db, team_id, user_id)
            team = db.get(Team, team_id)
            assert team
            members = db.execute(
                select(Member, User.email)
                .join(User, User.id == Member.user_id)
                .where(Member.team_id == team_id)
                .order_by(Member.role.desc(), User.email)
            )
            invites = db.scalars(
                select(Invite).where(Invite.team_id == team_id).order_by(Invite.id)
            )
            return TeamView(
                id=team.id,
                name=team.name,
                role=me.role,
                can_publish=me.can_publish,
                members=[
                    MemberView(m.user_id, email, m.role, m.can_publish) for m, email in members
                ],
                invites=[(invite.id, invite.email) for invite in invites],
            )

    def invite(self, team_id: str, user_id: int, email: str) -> None:
        email = email.strip().lower()
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            count = len(db.scalars(select(Member).where(Member.team_id == team_id)).all())
            if count >= MAX_MEMBERS:
                raise StoreError(409, "TEAM_FULL", f"一个团队最多 {MAX_MEMBERS} 人")
            user = db.scalar(select(User).where(User.email == email))
            if user:
                if db.get(Member, (team_id, user.id)):
                    raise StoreError(409, "ALREADY_MEMBER", "这个人已经在团队里了")
                db.add(Member(team_id=team_id, user_id=user.id))
            elif not db.scalar(
                select(Invite).where(Invite.team_id == team_id, Invite.email == email)
            ):
                db.add(Invite(team_id=team_id, email=email, invited_by=user_id))

    def cancel_invite(self, team_id: str, user_id: int, invite_id: int) -> None:
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            invite = db.get(Invite, invite_id)
            if invite and invite.team_id == team_id:
                db.delete(invite)

    def set_can_publish(self, team_id: str, user_id: int, member_id: int, allowed: bool) -> None:
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            member = self._member(db, team_id, member_id)
            if member.role != "owner":
                member.can_publish = allowed

    def remove(self, team_id: str, user_id: int, member_id: int) -> None:
        """创建者移除别人，成员自己退出；创建者不能退出自己的团队。"""
        with self.session.begin() as db:
            if member_id != user_id:
                self._owner(db, team_id, user_id)
            member = self._member(db, team_id, member_id)
            if member.role == "owner":
                raise StoreError(409, "OWNER_STAYS", "团队创建者不能离开自己的团队")
            db.delete(member)

    def join_invited(self, user: User) -> None:
        """刚注册的邮箱：加入邀请过它的团队。"""
        with self.session.begin() as db:
            for invite in db.scalars(select(Invite).where(Invite.email == user.email)):
                if not db.get(Member, (invite.team_id, user.id)):
                    db.add(Member(team_id=invite.team_id, user_id=user.id))
                db.delete(invite)
