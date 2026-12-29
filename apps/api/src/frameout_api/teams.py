"""团队：成员共享一个资产库，每个人的项目和画布仍然只属于自己。

创建者管理团队：按邮箱邀请成员、移除成员、给成员开关"能发布"（往团队资产库发新版本）。
开启邮件后按链接确认加入。未配置邮件的本机服务保留原有行为。
"""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import Boolean, ForeignKey, String, select, update
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .invite_mail import EMAIL, MAX_INVITE_DAYS, InviteMail
from .limits import optional_limit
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


class Allowance(Base):
    __tablename__ = "team_allowances"
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    limit_fen: Mapped[int]


def lock_team(db: Session, team_id: str) -> None:
    # Serialize membership removal, allowance changes and new holds on Postgres and SQLite.
    db.execute(update(Team).where(Team.id == team_id).values(name=Team.name))


class Invite(Base):
    """待加入的邮箱。"""

    __tablename__ = "team_invites"
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    invited_by: Mapped[int] = mapped_column(ForeignKey("users.id"))


class InviteLink(Base):
    __tablename__ = "team_invite_links"
    invite_id: Mapped[int] = mapped_column(ForeignKey("team_invites.id"), primary_key=True)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))
    lifetime_days: Mapped[int] = mapped_column(server_default="7")

    @property
    def expires_at(self) -> datetime:
        return self.created_at.replace(tzinfo=UTC) + timedelta(days=self.lifetime_days)

    @property
    def resend_at(self) -> datetime:
        return self.created_at.replace(tzinfo=UTC) + timedelta(minutes=1)

    @property
    def expired(self) -> bool:
        return self.expires_at <= datetime.now(UTC)


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class MemberView:
    user_id: int
    email: str
    role: str
    can_publish: bool


@dataclass
class InviteView:
    id: int
    email: str
    expires_at: datetime | None
    resend_at: datetime | None
    expired: bool


@dataclass
class TeamView:
    id: str
    name: str
    role: str
    can_publish: bool
    members: list[MemberView]
    invites: list[InviteView]
    mail_invites: bool
    invite_days: int


NOT_FOUND = StoreError(404, "NO_TEAM", "没有这个团队，或者你不在这个团队里")
OWNER_ONLY = StoreError(403, "OWNER_ONLY", "只有团队创建者可以这样做")


class Teams:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session
        self.invite_days = (
            optional_limit("FRAMEOUT_INVITE_DAYS", MAX_INVITE_DAYS) or MAX_INVITE_DAYS
        )
        self.mail = InviteMail.configured(self.invite_days)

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
            invites = []
            if me.role == "owner":
                pending = db.execute(
                    select(Invite, InviteLink)
                    .outerjoin(InviteLink, InviteLink.invite_id == Invite.id)
                    .where(Invite.team_id == team_id)
                    .order_by(Invite.id)
                )
                invites = [
                    InviteView(
                        id=invite.id,
                        email=invite.email,
                        expires_at=link.expires_at if link else None,
                        resend_at=link.resend_at if link else None,
                        expired=link.expired if link else False,
                    )
                    for invite, link in pending
                ]
            return TeamView(
                id=team.id,
                name=team.name,
                role=me.role,
                can_publish=me.can_publish,
                members=[
                    MemberView(m.user_id, email, m.role, m.can_publish) for m, email in members
                ],
                mail_invites=self.mail is not None,
                invite_days=self.invite_days,
                invites=invites,
            )

    def invite(self, team_id: str, user_id: int, email: str) -> None:
        email = email.strip().lower()
        if self.mail:
            if not EMAIL.fullmatch(email):
                raise StoreError(400, "BAD_EMAIL", "请填写单个有效的邮箱地址")
            team, token = self._issue(team_id, user_id, email)
            # Commit first. Never keep a DB connection occupied during SMTP delivery.
            self.mail.send(email, team, token)
            return
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            count = len(db.scalars(select(Member).where(Member.team_id == team_id)).all())
            if count >= MAX_MEMBERS:
                raise StoreError(409, "TEAM_FULL", f"一个团队最多 {MAX_MEMBERS} 人")
            user = db.scalar(select(User).where(User.email == email))
            pending = db.scalar(
                select(Invite).where(Invite.team_id == team_id, Invite.email == email)
            )
            if pending and db.get(InviteLink, pending.id):
                raise StoreError(409, "AWAITING_CONFIRMATION", "请确认或取消已有的邮件邀请")
            if user:
                if db.get(Member, (team_id, user.id)):
                    raise StoreError(409, "ALREADY_MEMBER", "这个人已经在团队里了")
                db.add(Member(team_id=team_id, user_id=user.id))
            elif not db.scalar(
                select(Invite).where(Invite.team_id == team_id, Invite.email == email)
            ):
                db.add(Invite(team_id=team_id, email=email, invited_by=user_id))

    def _issue(self, team_id: str, user_id: int, email: str) -> tuple[str, str]:
        token = secrets.token_urlsafe(32)
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            team = db.get(Team, team_id, with_for_update=True)
            assert team
            existing = db.scalar(select(User).where(User.email == email))
            if existing and db.get(Member, (team_id, existing.id)):
                raise StoreError(409, "ALREADY_MEMBER", "这个人已经在团队里了")
            pending = list(db.scalars(select(Invite).where(Invite.team_id == team_id)))
            invite = next((i for i in pending if i.email == email), None)
            if not invite:
                count = len(db.scalars(select(Member).where(Member.team_id == team_id)).all())
                if count + len(pending) >= MAX_MEMBERS:
                    raise StoreError(409, "TEAM_FULL", "团队人数和待确认邀请已达上限")
                invite = Invite(team_id=team_id, email=email, invited_by=user_id)
                db.add(invite)
                db.flush()
            current = db.get(InviteLink, invite.id)
            if current:
                now = datetime.now(UTC)
                if now < current.resend_at:
                    raise StoreError(429, "INVITE_RECENT", "请一分钟后再发送邀请")
                current.digest = _digest(token)
                current.created_at = now
                current.lifetime_days = self.invite_days
            else:
                db.add(
                    InviteLink(
                        invite_id=invite.id,
                        digest=_digest(token),
                        lifetime_days=self.invite_days,
                    )
                )
            return team.name, token

    def accept(self, user: User, token: str) -> str:
        with self.session.begin() as db:
            link = db.scalar(
                select(InviteLink).where(InviteLink.digest == _digest(token)).with_for_update()
            )
            if not link or link.expired:
                raise StoreError(404, "INVALID_INVITE", "邀请已失效，请向团队创建者索取新邀请")
            invite = db.get(Invite, link.invite_id)
            if not invite or user.email != invite.email:
                raise StoreError(403, "INVITE_EMAIL", "请用收到邀请的邮箱登录")
            team_id = invite.team_id
            if not db.get(Member, (team_id, user.id)):
                team = db.get(Team, team_id, with_for_update=True)
                if not team:
                    raise NOT_FOUND
                if (
                    len(db.scalars(select(Member).where(Member.team_id == team_id)).all())
                    >= MAX_MEMBERS
                ):
                    raise StoreError(409, "TEAM_FULL", "团队人数已达上限")
                db.add(Member(team_id=team_id, user_id=user.id))
            db.delete(link)
            db.flush()
            db.delete(invite)
            return team_id

    def preview(self, user: User, token: str) -> tuple[str, datetime]:
        """Read the current invitation without reserving, consuming or refreshing it."""
        with self.session() as db:
            row = db.execute(
                select(InviteLink, Invite.email, Team.name)
                .join(Invite, Invite.id == InviteLink.invite_id)
                .join(Team, Team.id == Invite.team_id)
                .where(InviteLink.digest == _digest(token))
            ).one_or_none()
            if not row or row[0].expired:
                raise StoreError(404, "INVALID_INVITE", "邀请已失效，请向团队创建者索取新邀请")
            link, email, name = row
            if user.email != email:
                raise StoreError(403, "INVITE_EMAIL", "请用收到邀请的邮箱登录")
            return name, link.expires_at

    def cancel_invite(self, team_id: str, user_id: int, invite_id: int) -> None:
        with self.session.begin() as db:
            self._owner(db, team_id, user_id)
            invite = db.get(Invite, invite_id)
            if invite and invite.team_id == team_id:
                link = db.get(InviteLink, invite.id, with_for_update=True)
                if link:
                    db.delete(link)
                    db.flush()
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
            lock_team(db, team_id)
            if member_id != user_id:
                self._owner(db, team_id, user_id)
            member = self._member(db, team_id, member_id)
            if member.role == "owner":
                raise StoreError(409, "OWNER_STAYS", "团队创建者不能离开自己的团队")
            allowance = db.get(Allowance, (team_id, member_id))
            if allowance:
                db.delete(allowance)
            from .team_notices import forget_team

            forget_team(db, team_id, member_id)
            db.delete(member)

    def join_invited(self, user: User) -> None:
        """刚注册的邮箱：加入邀请过它的团队。"""
        with self.session.begin() as db:
            for invite in db.scalars(select(Invite).where(Invite.email == user.email)):
                if db.get(InviteLink, invite.id):
                    continue
                if not db.get(Member, (invite.team_id, user.id)):
                    db.add(Member(team_id=invite.team_id, user_id=user.id))
                db.delete(invite)
