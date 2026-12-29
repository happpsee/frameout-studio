"""按剧授权，每集仅记录归属。旧分集没有归属记录，沿用原团队权限。"""

import secrets
from dataclasses import dataclass

from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, delete, select, update
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, StoreError
from .teams import NOT_FOUND, OWNER_ONLY, Member


class Series(Base):
    __tablename__ = "team_series"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    title: Mapped[str] = mapped_column(String(80))
    revision: Mapped[int] = mapped_column(default=1)


class SeriesEpisode(Base):
    __tablename__ = "team_series_episodes"
    episode_id: Mapped[str] = mapped_column(ForeignKey("team_episodes.id"), primary_key=True)
    series_id: Mapped[str] = mapped_column(ForeignKey("team_series.id"), index=True)


class Permission(Base):
    # A row grants view access. Editing and delivery are independent options.
    __tablename__ = "team_series_permissions"
    series_id: Mapped[str] = mapped_column(ForeignKey("team_series.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    edit: Mapped[bool]
    deliver: Mapped[bool]


class Grant(BaseModel):
    user_id: int
    edit: bool = False
    deliver: bool = False


class SeriesIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    grants: list[Grant] = Field(default_factory=list, max_length=50)
    revision: int | None = None


class SeriesOut(SeriesIn):
    id: str
    edit: bool
    deliver: bool


def require_member(db: Session, team: str, user: int) -> Member:
    actor = db.get(Member, (team, user))
    if not actor:
        raise NOT_FOUND
    return actor


def visible_links(db: Session, actor: Member) -> dict[str, str | None]:
    """No mapping means a legacy episode. A null value explicitly denies access."""
    rows = db.execute(
        select(SeriesEpisode.episode_id, Series.id, Permission.user_id)
        .join(Series, Series.id == SeriesEpisode.series_id)
        .outerjoin(
            Permission, (Permission.series_id == Series.id) & (Permission.user_id == actor.user_id)
        )
        .where(Series.team_id == actor.team_id)
    )
    return {ep: (sid if actor.role == "owner" or allowed else None) for ep, sid, allowed in rows}


@dataclass
class Scope:
    series_id: str | None
    viewers: set[int]
    editors: set[int]
    deliverers: set[int]


def access_for(db: Session, actor: Member, episode_id: str, editor_id: int | None) -> Scope:
    link = db.get(SeriesEpisode, episode_id)
    people = db.scalars(select(Member).where(Member.team_id == actor.team_id)).all()
    all_ids = {p.user_id for p in people}
    owners = {p.user_id for p in people if p.role == "owner"}
    if not link:
        editors = owners | ({editor_id} if editor_id in all_ids and editor_id else set())
        return Scope(None, all_ids, editors, all_ids)
    series = db.get(Series, link.series_id)
    if not series or series.team_id != actor.team_id:
        raise NOT_FOUND
    scope = Scope(series.id, owners.copy(), owners.copy(), owners.copy())
    for grant in db.scalars(select(Permission).where(Permission.series_id == series.id)):
        if grant.user_id not in all_ids:
            continue
        scope.viewers.add(grant.user_id)
        if grant.edit:
            scope.editors.add(grant.user_id)
        if grant.deliver:
            scope.deliverers.add(grant.user_id)
    if actor.user_id not in scope.viewers:
        raise NOT_FOUND
    return scope


def set_series(db: Session, actor: Member, episode_id: str, series_id: str | None) -> None:
    old = db.get(SeriesEpisode, episode_id)
    if series_id is None:
        if old:
            db.delete(old)
        return
    series = db.get(Series, series_id)
    if not series or series.team_id != actor.team_id:
        raise NOT_FOUND
    if old:
        old.series_id = series_id
    else:
        db.add(SeriesEpisode(episode_id=episode_id, series_id=series_id))


class SeriesLibrary:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    def listing(self, team: str, user: int) -> list[SeriesOut]:
        with self.session() as db:
            owner = require_member(db, team, user).role == "owner"
            grants: dict[str, list[Grant]] = {}
            for grant in db.scalars(select(Permission).join(Series).where(Series.team_id == team)):
                if owner or grant.user_id == user:
                    grants.setdefault(grant.series_id, []).append(
                        Grant.model_validate(grant, from_attributes=True)
                    )
            result = []
            for series in db.scalars(
                select(Series).where(Series.team_id == team).order_by(Series.title, Series.id)
            ):
                rows = grants.get(series.id, [])
                if not owner and not rows:
                    continue
                result.append(
                    SeriesOut(
                        id=series.id,
                        title=series.title,
                        revision=series.revision,
                        edit=owner or rows[0].edit,
                        deliver=owner or rows[0].deliver,
                        grants=rows if owner else [],
                    )
                )
            return result

    def save(self, team: str, user: int, body: SeriesIn, sid: str | None = None) -> None:
        with self.session.begin() as db:
            if require_member(db, team, user).role != "owner":
                raise OWNER_ONLY
            if not body.title.strip():
                raise StoreError(422, "EMPTY_SERIES", "请填写剧名")
            members = set(
                db.scalars(
                    select(Member.user_id).where(Member.team_id == team, Member.role != "owner")
                )
            )
            ids = {g.user_id for g in body.grants}
            if len(ids) != len(body.grants) or not ids.issubset(members):
                raise StoreError(422, "INVALID_GRANT", "请重新选择当前团队成员")
            if sid is None:
                sid = secrets.token_hex(8)
                db.add(Series(id=sid, team_id=team, title=body.title.strip()))
                db.flush()
            else:
                changed = db.scalar(
                    update(Series)
                    .where(
                        Series.id == sid, Series.team_id == team, Series.revision == body.revision
                    )
                    .values(title=body.title.strip(), revision=Series.revision + 1)
                    .returning(Series.id)
                )
                if not changed:
                    raise StoreError(409, "SERIES_CHANGED", "剧集权限已改变，请刷新后再试")
                db.execute(delete(Permission).where(Permission.series_id == sid))
            db.add_all(Permission(series_id=sid, **grant.model_dump()) for grant in body.grants)
