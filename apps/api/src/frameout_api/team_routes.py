"""团队的接口：建团队、看成员、按邮箱邀请、开关发布权限、移除成员或退出。"""

from collections.abc import Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .store import User
from .teams import Teams, TeamView


class TeamIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class InviteIn(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)


class PublishIn(BaseModel):
    can_publish: bool


class TeamOut(BaseModel):
    id: str
    name: str
    role: str
    can_publish: bool


class MemberOut(BaseModel):
    user_id: int
    email: str
    role: str
    can_publish: bool


class InviteOut(BaseModel):
    id: int
    email: str


class TeamDetail(TeamOut):
    members: list[MemberOut]
    invites: list[InviteOut]


class TeamList(BaseModel):
    teams: list[TeamOut]


def detail(view: TeamView) -> TeamDetail:
    return TeamDetail(
        id=view.id,
        name=view.name,
        role=view.role,
        can_publish=view.can_publish,
        members=[MemberOut(**vars(member)) for member in view.members],
        invites=[InviteOut(id=id, email=email) for id, email in view.invites],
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
        return detail(teams.view(teams.create(me[0].id, body.name), me[0].id))

    @router.get("/{team_id}")
    def show(team_id: str, me: Me) -> TeamDetail:
        return detail(teams.view(team_id, me[0].id))

    @router.post("/{team_id}/invites")
    def invite(team_id: str, body: InviteIn, me: Me) -> TeamDetail:
        teams.invite(team_id, me[0].id, body.email)
        return detail(teams.view(team_id, me[0].id))

    @router.delete("/{team_id}/invites/{invite_id}")
    def cancel(team_id: str, invite_id: int, me: Me) -> TeamDetail:
        teams.cancel_invite(team_id, me[0].id, invite_id)
        return detail(teams.view(team_id, me[0].id))

    @router.patch("/{team_id}/members/{user_id}")
    def publish(team_id: str, user_id: int, body: PublishIn, me: Me) -> TeamDetail:
        teams.set_can_publish(team_id, me[0].id, user_id, body.can_publish)
        return detail(teams.view(team_id, me[0].id))

    @router.delete("/{team_id}/members/{user_id}", status_code=204)
    def remove(team_id: str, user_id: int, me: Me) -> Response:
        teams.remove(team_id, me[0].id, user_id)
        return Response(status_code=204)

    return router
