"""Team details visible to a specific member, including invites for owners only."""

from dataclasses import dataclass
from datetime import datetime


@dataclass
class MemberView:
    user_id: int
    membership_id: str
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
    domain_blocked: bool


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
