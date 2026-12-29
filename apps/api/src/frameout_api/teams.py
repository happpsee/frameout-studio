"""团队：成员共享一个资产库，每个人的项目和画布仍然只属于自己。

创建者管理团队：按邮箱邀请成员、移除成员、给成员开关"能发布"（往团队资产库发新版本）。
开启邮件后按链接确认加入。未配置邮件的本机服务保留原有行为。
"""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import Boolean, ForeignKey, String, delete, func, select, update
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
    # Serialize membership and invitation changes, allowance changes and new holds on Postgres and SQLite.
    db.execute(update(Team).where(Team.id == team_id).values(name=Team.name))


class Invite(Base):
    """待加入的邮箱。"""

    __tablename__ = "team_invites"
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    invited_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    nonce: Mapped[str | None] = mapped_column(default=lambda: secrets.token_hex(16))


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
    revision: str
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
    member_limit: int
    reserved: int | None


NOT_FOUND = StoreError(404, "NO_TEAM", "没有这个团队，或者你不在这个团队里")
OWNER_ONLY = StoreError(403, "OWNER_ONLY", "只有团队创建者可以这样做")


def _revision(invite: Invite, link: InviteLink | None) -> str:
    # A comparison tag, not an invitation credential. Include the recipient because
    # SQLite may recycle an integer id after the last invitation has been deleted.
    version = link.digest if link else invite.nonce
    return _digest(f"{invite.team_id}:{invite.id}:{invite.email}:{version}")[:32]


def _check_revision(expected: str | None, invite: Invite | None, link: InviteLink | None) -> None:
    if expected is not None and expected != (_revision(invite, link) if invite else "new"):
        raise StoreError(409, "INVITE_CHANGED", "邀请已变更，请核对后再试")


def _member_count(db: Session, team_id: str) -> int:
    return db.scalar(select(func.count()).select_from(Member).where(Member.team_id == team_id)) or 0


def _pending(db: Session, team_id: str) -> dict[str, tuple[Invite, InviteLink | None]]:
    rows = db.execute(
        select(Invite, InviteLink)
        .outerjoin(InviteLink, InviteLink.invite_id == Invite.id)
        .where(Invite.team_id == team_id)
        .order_by(Invite.id)
    )
    # Older workers could insert duplicates. A mail link always overrides local auto-join.
    recipients: dict[str, tuple[Invite, InviteLink | None]] = {}
    for invite, link in rows:
        if invite.email not in recipients or link:
            recipients[invite.email] = (invite, link)
    return recipients


def _clear(db: Session, team_id: str, email: str, keep: int | None = None) -> None:
    ids = select(Invite.id).where(Invite.team_id == team_id, Invite.email == email)
    if keep is not None:
        ids = ids.where(Invite.id != keep)
    db.execute(delete(InviteLink).where(InviteLink.invite_id.in_(ids)))
    db.execute(delete(Invite).where(Invite.id.in_(ids)))


class Teams:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session
        self.invite_days = (
            optional_limit("FRAMEOUT_INVITE_DAYS", MAX_INVITE_DAYS) or MAX_INVITE_DAYS
        )
        self.member_limit = optional_limit("FRAMEOUT_TEAM_MEMBER_LIMIT", MAX_MEMBERS) or MAX_MEMBERS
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
                invites = [
                    InviteView(
                        id=invite.id,
                        revision=_revision(invite, link),
                        email=invite.email,
                        expires_at=link.expires_at if link else None,
                        resend_at=link.resend_at if link else None,
                        expired=link.expired if link else False,
                    )
                    for invite, link in _pending(db, team_id).values()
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
                member_limit=self.member_limit,
                reserved=(sum(not i.expired for i in invites) if me.role == "owner" else None),
            )

    def invite(self, team_id: str, user_id: int, email: str, expected: str | None = None) -> None:
        email = email.strip().lower()
        if self.mail and not EMAIL.fullmatch(email):
            raise StoreError(400, "BAD_EMAIL", "请填写单个有效的邮箱地址")
        with self.session.begin() as db:
            lock_team(db, team_id)
            self._owner(db, team_id, user_id)
            user = db.scalar(select(User).where(User.email == email))
            if user and db.get(Member, (team_id, user.id)):
                raise StoreError(409, "ALREADY_MEMBER", "这个人已经在团队里了")
            pending = _pending(db, team_id)
            active = {e for e, (_, link) in pending.items() if not link or not link.expired}
            invite, current = pending.get(email, (None, None))
            _check_revision(expected, invite, current)
            if not self.mail and current:
                raise StoreError(409, "AWAITING_CONFIRMATION", "请确认或取消已有的邮件邀请")
            count = _member_count(db, team_id)
            # Renewing or converting a live reservation does not consume another seat.
            if count >= self.member_limit or (
                email not in active and count + len(active) >= self.member_limit
            ):
                raise StoreError(
                    409, "TEAM_FULL", f"团队人数和有效邀请最多共 {self.member_limit} 人"
                )
            if not self.mail and user:
                db.add(Member(team_id=team_id, user_id=user.id))
                if invite:
                    _clear(db, team_id, email)
                return
            if invite:
                _clear(db, team_id, email, keep=invite.id)
            else:
                invite = Invite(team_id=team_id, email=email, invited_by=user_id)
                db.add(invite)
                db.flush()
            if self.mail:
                team = db.get(Team, team_id)
                assert team
                team_name = team.name
                token = self._issue(db, invite, current)
        if self.mail:
            # Never keep a DB connection occupied during SMTP delivery.
            self.mail.send(email, team_name, token)
        else:
            # Registration may have committed after our User lookup but before our
            # invitation became visible to join_invited on another PostgreSQL worker.
            with self.session() as db:
                registered = db.scalar(select(User).where(User.email == email))
            if registered:
                self._join_local(registered, team_id)

    def _issue(self, db: Session, invite: Invite, current: InviteLink | None) -> str:
        token = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        if current is None:
            current = InviteLink(invite_id=invite.id)
            db.add(current)
        elif now < current.resend_at:
            raise StoreError(429, "INVITE_RECENT", "请一分钟后再发送邀请")
        current.digest = _digest(token)
        current.created_at = now
        current.lifetime_days = self.invite_days
        return token

    def accept(self, user: User, token: str) -> str:
        digest = _digest(token)
        with self.session() as db:
            team_id = db.scalar(
                select(Invite.team_id)
                .join(InviteLink, InviteLink.invite_id == Invite.id)
                .where(InviteLink.digest == digest)
            )
        if not team_id:
            raise StoreError(404, "INVALID_INVITE", "邀请已失效，请向团队创建者索取新邀请")
        with self.session.begin() as db:
            # Always lock team before link, then recheck after cancellation or replacement.
            lock_team(db, team_id)
            link = db.scalar(select(InviteLink).where(InviteLink.digest == digest))
            if not link or link.expired:
                raise StoreError(404, "INVALID_INVITE", "邀请已失效，请向团队创建者索取新邀请")
            invite = db.get(Invite, link.invite_id)
            if not invite or invite.team_id != team_id or user.email != invite.email:
                raise StoreError(403, "INVITE_EMAIL", "请用收到邀请的邮箱登录")
            if not db.get(Member, (team_id, user.id)):
                if _member_count(db, team_id) >= self.member_limit:
                    raise StoreError(409, "TEAM_FULL", "团队人数已达上限")
                db.add(Member(team_id=team_id, user_id=user.id))
            _clear(db, team_id, user.email)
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

    def cancel_invite(
        self, team_id: str, user_id: int, invite_id: int, expected: str | None = None
    ) -> None:
        with self.session.begin() as db:
            lock_team(db, team_id)
            self._owner(db, team_id, user_id)
            invite = db.get(Invite, invite_id)
            if invite and invite.team_id == team_id:
                if expected is not None:
                    _check_revision(expected, *_pending(db, team_id)[invite.email])
                _clear(db, team_id, invite.email)
            elif expected is not None:
                raise StoreError(409, "INVITE_CHANGED", "邀请已变更，请核对后再试")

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
        """Skip full teams without preventing registration or joining other teams."""
        with self.session() as db:
            teams = set(db.scalars(select(Invite.team_id).where(Invite.email == user.email)))
        for team_id in sorted(teams):
            self._join_local(user, team_id)

    def _join_local(self, user: User, team_id: str) -> None:
        with self.session.begin() as db:
            lock_team(db, team_id)
            candidate = _pending(db, team_id).get(user.email)
            if not candidate or candidate[1]:
                return
            if not db.get(Member, (team_id, user.id)):
                if _member_count(db, team_id) >= self.member_limit:
                    return
                db.add(Member(team_id=team_id, user_id=user.id))
            _clear(db, team_id, user.email)
