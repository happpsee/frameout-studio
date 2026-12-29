"""团队资产库的接口：发布新版本、看最新版和历史版本、上传和读取图片。"""

from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response
from pydantic import BaseModel, Field

from .store import User
from .team_library import TeamLibrary, VersionView

Id = Annotated[str, Field(pattern=r"^[\w-]{1,64}$")]
Short = Annotated[str, Field(max_length=40)]


class PictureAccess(BaseModel):
    user_id: int
    url: str | None


class ImageIn(BaseModel):
    hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    view: str = Field(max_length=10)


class LookIn(BaseModel):
    id: Id
    name: Short
    description: str = Field(max_length=1000)
    images: list[ImageIn] = Field(max_length=12)


class AssetContent(BaseModel):
    """One version of a team asset, whole."""

    kind: Literal["character", "prop", "scene", "style"]
    name: str = Field(min_length=1, max_length=40)
    aliases: list[Short] = Field(max_length=20)
    description: str = Field(max_length=1000)
    world: Short = ""
    looks: list[LookIn] = Field(min_length=1, max_length=20)
    voice: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{3,80}$")


class PublishIn(BaseModel):
    asset_id: Id | None = None
    content: AssetContent


class VersionOut(BaseModel):
    asset_id: str
    number: int
    content: AssetContent
    published_by: str
    published_at: datetime


class Assets(BaseModel):
    assets: list[VersionOut]


class Versions(BaseModel):
    versions: list[VersionOut]


def out(view: VersionView) -> VersionOut:
    return VersionOut(
        asset_id=view.asset_id,
        number=view.number,
        content=AssetContent.model_validate(view.content),
        published_by=view.published_by,
        published_at=view.published_at,
    )


def library_routes(library: TeamLibrary, signed_in: Callable[..., Any]) -> APIRouter:
    router = APIRouter(prefix="/teams/{team_id}")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    @router.get("/assets")
    def latest(team_id: str, me: Me) -> Assets:
        return Assets(assets=[out(view) for view in library.latest(team_id, me[0].id)])

    @router.post("/assets", status_code=201)
    def publish(team_id: str, body: PublishIn, me: Me) -> VersionOut:
        content = body.content.model_dump()
        return out(library.publish(team_id, me[0].id, body.asset_id, content))

    @router.get("/assets/{asset_id}/versions")
    def versions(team_id: str, asset_id: str, me: Me) -> Versions:
        return Versions(versions=[out(v) for v in library.versions(team_id, me[0].id, asset_id)])

    @router.put("/media/{digest}", status_code=204)
    async def put_media(team_id: str, digest: str, request: Request, me: Me) -> Response:
        data = await request.body()
        kind = request.headers.get("content-type", "")
        await run_in_threadpool(library.put_media, team_id, me[0].id, digest, data, kind)
        return Response(status_code=204)

    @router.get("/media/{digest}/access")
    def access(team_id: str, digest: str, me: Me, response: Response) -> PictureAccess:
        url, _ = library.media_access(team_id, me[0].id, digest)
        response.headers["Cache-Control"] = "no-store"
        return PictureAccess(user_id=me[0].id, url=url)

    @router.get("/media/{digest}")
    def media(team_id: str, digest: str, me: Me) -> Response:
        url, kind = library.media_access(team_id, me[0].id, digest)
        headers = {"Cache-Control": "private, no-store"}
        if url:
            return RedirectResponse(url, status_code=302, headers=headers)
        return Response(library.pictures.local(digest), media_type=kind, headers=headers)

    return router
