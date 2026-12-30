"""团队的接口：建团队、看成员、按邮箱邀请、开关发布权限、移除成员或退出。"""

from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .api_tokens import is_api_token
from .store import StoreError, User
from .team_views import TeamView
from .teams import Teams


class TeamIn(BaseModel):
    request_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    name: str = Field(min_length=1, max_length=40)


class InviteIn(BaseModel):
    expected: str | None = Field(default=None, pattern=r"^(new|[0-9a-f]{32})$")
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)


class AcceptIn(BaseModel):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class InvitePreviewOut(BaseModel):
    name: str
    expires_at: datetime


class PublishIn(BaseModel):
    membership_id: str | None = None
    can_publish: bool


class TeamOut(BaseModel):
    id: str
    name: str
    role: str
    can_publish: bool


class MemberOut(BaseModel):
    membership_id: str
    user_id: int
    email: str
    role: str
    can_publish: bool


class InviteOut(BaseModel):
    revision: str
    id: int
    email: str
    expires_at: datetime | None
    resend_at: datetime | None
    expired: bool
    domain_blocked: bool


class TeamDetail(TeamOut):
    members: list[MemberOut]
    invites: list[InviteOut]
    mail_invites: bool
    invite_days: int
    member_limit: int
    reserved: int | None


class TeamList(BaseModel):
    teams: list[TeamOut]


def detail(view: TeamView) -> TeamDetail:
    return TeamDetail(
        id=view.id,
        name=view.name,
        role=view.role,
        can_publish=view.can_publish,
        members=[MemberOut(**vars(member)) for member in view.members],
        mail_invites=view.mail_invites,
        invite_days=view.invite_days,
        member_limit=view.member_limit,
        reserved=view.reserved,
        invites=[InviteOut(**vars(invite)) for invite in view.invites],
    )


def team_routes(teams: Teams, signed_in: Callable[..., Any]) -> APIRouter:
    router = APIRouter(prefix="/teams")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    @router.get("")
    def mine(me: Me) -> TeamList:
        return TeamList(
            teams=[
                TeamOut(id=t.id, name=t.name, role=m.role, can_publish=m.can_publish)
                for t, m in teams.mine(me[0].id)
            ]
        )

    @router.post("", status_code=201)
    def create(body: TeamIn, me: Me) -> TeamDetail:
        return detail(teams.view(teams.create(me[0].id, body.name, body.request_id), me[0].id))

    @router.post("/invitations/preview")
    def preview(body: AcceptIn, me: Me) -> InvitePreviewOut:
        if is_api_token(me[1]):
            raise StoreError(403, "NEEDS_SIGN_IN", "请先登录再查看邀请")
        name, expires_at = teams.preview(me[0], body.token)
        return InvitePreviewOut(name=name, expires_at=expires_at)

    @router.post("/invitations/accept")
    def accept(body: AcceptIn, me: Me) -> TeamDetail:
        if is_api_token(me[1]):
            raise StoreError(403, "NEEDS_SIGN_IN", "请先登录再接受邀请")
        return detail(teams.view(teams.accept(me[0], body.token), me[0].id))

    @router.get("/{team_id}")
    def show(team_id: str, me: Me) -> TeamDetail:
        return detail(teams.view(team_id, me[0].id))

    @router.post("/{team_id}/invites")
    def invite(team_id: str, body: InviteIn, me: Me) -> TeamDetail:
        teams.invite(team_id, me[0].id, body.email, body.expected)
        return detail(teams.view(team_id, me[0].id))

    @router.delete("/{team_id}/invites/{invite_id}")
    @router.delete("/{team_id}/invites/{invite_id}/{revision}")
    def cancel(team_id: str, invite_id: int, me: Me, revision: str | None = None) -> TeamDetail:
        teams.cancel_invite(team_id, me[0].id, invite_id, revision)
        return detail(teams.view(team_id, me[0].id))

    @router.patch("/{team_id}/members/{user_id}")
    def publish(team_id: str, user_id: int, body: PublishIn, me: Me) -> TeamDetail:
        teams.set_can_publish(team_id, me[0].id, user_id, body.can_publish, body.membership_id)
        return detail(teams.view(team_id, me[0].id))

    @router.delete("/{team_id}/members/{user_id}", status_code=204)
    @router.delete("/{team_id}/members/{user_id}/{membership_id}", status_code=204)
    def remove(team_id: str, user_id: int, me: Me, membership_id: str | None = None) -> Response:
        teams.remove(team_id, me[0].id, user_id, membership_id)
        return Response(status_code=204)

    return router
