from collections.abc import Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel

from .store import User
from .team_notices import Inbox, Notices
from .team_series import SeriesIn, SeriesLibrary, SeriesOut


class CreateSeries(SeriesIn):
    # Older clients expect the bare list. New clients can select by the committed ID
    # even if a second writer creates a series between our commit and the listing read.
    include_created: bool = False


class CreatedSeries(BaseModel):
    created_id: str
    series: list[SeriesOut]


def series_routes(
    series: SeriesLibrary, notices: Notices, signed_in: Callable[..., Any]
) -> APIRouter:
    router = APIRouter(prefix="/teams/{team_id}")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    @router.get("/series")
    def listing(team_id: str, me: Me) -> list[SeriesOut]:
        return series.listing(team_id, me[0].id)

    @router.post("/series", status_code=201)
    def create(team_id: str, body: CreateSeries, me: Me) -> list[SeriesOut] | CreatedSeries:
        sid = series.save(team_id, me[0].id, body)
        items = series.listing(team_id, me[0].id)
        return CreatedSeries(created_id=sid, series=items) if body.include_created else items

    @router.patch("/series/{sid}")
    def update(team_id: str, sid: str, body: SeriesIn, me: Me) -> list[SeriesOut]:
        series.save(team_id, me[0].id, body, sid)
        return series.listing(team_id, me[0].id)

    @router.get("/notices")
    def inbox(team_id: str, me: Me) -> Inbox:
        return notices.inbox(team_id, me[0].id)

    @router.patch("/notices/read")
    def mark_all(team_id: str, me: Me) -> Inbox:
        return notices.inbox(team_id, me[0].id, 0)

    @router.patch("/notices/{notice_id}")
    def mark(team_id: str, notice_id: Annotated[int, Path(ge=1)], me: Me) -> Inbox:
        return notices.inbox(team_id, me[0].id, notice_id)

    return router
