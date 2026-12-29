"""团队成片独立于私人项目。仅保存分工、明确交付的版本和该版本的审片意见。"""

import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, UniqueConstraint, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, Session, declared_attr, mapped_column, sessionmaker
from sqlalchemy.orm.exc import StaleDataError

from .store import Base, StoreError
from .team_notices import notify
from .team_series import Scope, SeriesEpisode, access_for, require_member, set_series, visible_links
from .teams import NOT_FOUND


class Episode(Base):
    __tablename__ = "team_episodes"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id"), index=True)
    title: Mapped[str] = mapped_column(String(80))
    editor_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))


class Shot(Base):
    __tablename__ = "team_shots"
    episode_id: Mapped[str] = mapped_column(ForeignKey("team_episodes.id"), primary_key=True)
    number: Mapped[int] = mapped_column(primary_key=True)
    assignee_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    version: Mapped[int] = mapped_column(default=0)
    status: Mapped[str] = mapped_column(String(12), default="assigned")
    revision: Mapped[int] = mapped_column(nullable=False)

    @declared_attr.directive
    def __mapper_args__(cls) -> dict[str, object]:
        return {"version_id_col": cls.revision}


class Take(Base):
    __tablename__ = "team_takes"
    __table_args__ = (UniqueConstraint("episode_id", "number", "version"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    episode_id: Mapped[str] = mapped_column(ForeignKey("team_episodes.id"), index=True)
    number: Mapped[int]
    version: Mapped[int]
    author_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    duration_ms: Mapped[int]
    kind: Mapped[str] = mapped_column(String(32))


class Note(Base):
    __tablename__ = "team_take_notes"
    id: Mapped[int] = mapped_column(primary_key=True)
    take_id: Mapped[str] = mapped_column(ForeignKey("team_takes.id"), index=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    at_ms: Mapped[int]
    message: Mapped[str] = mapped_column(String(1000))
    mention_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    decision: Mapped[str | None] = mapped_column(String(12))


class EpisodeIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    editor_id: int | None = None
    series_id: str | None = None


class Assign(BaseModel):
    first: int = Field(ge=1, le=9999)
    last: int = Field(ge=1, le=9999)
    assignee_id: int
    reassign: bool = False


class Review(BaseModel):
    take_id: str = Field(min_length=32, max_length=32)
    revision: int = Field(ge=1)
    at_ms: int = Field(ge=0)
    message: str = Field(default="", max_length=1000)
    mention_id: int | None = None
    decision: Literal["approved", "redo"] | None = None


class NoteOut(BaseModel):
    author_id: int
    at_ms: int
    message: str
    mention_id: int | None
    decision: str | None


class TakeOut(BaseModel):
    id: str
    author_id: int
    version: int
    duration_ms: int
    notes: list[NoteOut] = []


class ShotOut(BaseModel):
    number: int
    revision: int
    assignee_id: int
    status: str
    takes: list[TakeOut] = []


class EpisodeOut(EpisodeIn):
    id: str


class Cut(EpisodeOut):
    me: int
    can_direct: bool
    can_comment: bool
    viewers: list[int]
    deliverers: list[int]
    shots: list[ShotOut]


def conflict() -> StoreError:
    return StoreError(409, "SHOT_CHANGED", "镜头已更新，请刷新后再试")


class Episodes:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    @contextmanager
    def access(
        self, team: str, user: int, episode: str
    ) -> Iterator[tuple[Session, Scope, Episode]]:
        try:
            with self.session.begin() as db:
                actor = require_member(db, team, user)
                item = db.get(Episode, episode)
                if not item or item.team_id != team:
                    raise NOT_FOUND
                yield db, access_for(db, actor, episode, item.editor_id), item
        except (IntegrityError, StaleDataError) as error:
            raise conflict() from error

    def list(self, team: str, user: int) -> list[EpisodeOut]:
        with self.session() as db:
            links = visible_links(db, require_member(db, team, user))
            rows = db.scalars(
                select(Episode).where(Episode.team_id == team).order_by(Episode.title, Episode.id)
            )
            return [
                EpisodeOut(
                    id=item.id,
                    title=item.title,
                    editor_id=item.editor_id,
                    series_id=links.get(item.id),
                )
                for item in rows
                if item.id not in links or links[item.id]
            ]

    def save(self, team: str, user: int, body: EpisodeIn, episode: str | None = None) -> str:
        with self.session.begin() as db:
            actor = require_member(db, team, user)
            if actor.role != "owner":
                raise StoreError(403, "OWNER_ONLY", "仅团队创建者可创建分集或指定剪辑")
            if not body.title.strip():
                raise StoreError(422, "EMPTY_TITLE", "请填写本集名称")
            if body.editor_id is not None:
                require_member(db, team, body.editor_id)
            if episode is None:
                item = Episode(id=secrets.token_hex(8), team_id=team)
                db.add(item)
            else:
                found = db.get(Episode, episode)
                if not found or found.team_id != team:
                    raise NOT_FOUND
                item = found
            item.title = body.title.strip()
            if episode is None or "series_id" in body.model_fields_set:
                db.flush()
                set_series(db, actor, item.id, body.series_id)
                db.flush()
            item.editor_id = None if db.get(SeriesEpisode, item.id) else body.editor_id
            return item.id

    def read(self, team: str, user: int, episode: str) -> Cut:
        with self.access(team, user, episode) as (db, scope, item):
            rows = db.scalars(select(Shot).where(Shot.episode_id == episode).order_by(Shot.number))
            shots = {s.number: ShotOut.model_validate(s, from_attributes=True) for s in rows}
            takes = {}
            for take in db.scalars(
                select(Take).where(Take.episode_id == episode).order_by(Take.version.desc())
            ):
                takes[take.id] = TakeOut.model_validate(take, from_attributes=True)
                shots[take.number].takes.append(takes[take.id])
            for note in db.scalars(
                select(Note).join(Take).where(Take.episode_id == episode).order_by(Note.id)
            ):
                takes[note.take_id].notes.append(NoteOut.model_validate(note, from_attributes=True))
            return Cut(
                id=item.id,
                title=item.title,
                editor_id=item.editor_id,
                me=user,
                can_direct=user in scope.editors,
                can_comment=not scope.series_id or user in scope.editors,
                viewers=sorted(scope.viewers),
                deliverers=sorted(scope.deliverers),
                series_id=scope.series_id,
                shots=list(shots.values()),
            )

    def assign(self, team: str, user: int, episode: str, body: Assign) -> None:
        with self.access(team, user, episode) as (db, scope, _item):
            if user not in scope.editors:
                raise StoreError(403, "DIRECT_ONLY", "仅团队创建者或本集剪辑能分配镜头")
            if body.assignee_id not in scope.deliverers:
                raise StoreError(403, "NO_DELIVERY", "负责人需要本剧的交付权限")
            if not 0 <= body.last - body.first < 200:
                raise StoreError(422, "BAD_RANGE", "每次可连续分配 1 至 200 个镜头")
            existing = {
                s.number: s
                for s in db.scalars(
                    select(Shot).where(
                        Shot.episode_id == episode, Shot.number.between(body.first, body.last)
                    )
                )
            }
            for number in range(body.first, body.last + 1):
                shot = existing.get(number)
                if not shot:
                    db.add(Shot(episode_id=episode, number=number, assignee_id=body.assignee_id))
                elif shot.assignee_id != body.assignee_id:
                    if shot.status not in ("assigned", "redo") or not body.reassign:
                        raise StoreError(
                            409,
                            "ALREADY_ASSIGNED",
                            f"镜头 {number} 已分配，只有待交付或重做的镜头可改派",
                        )
                    shot.assignee_id = body.assignee_id

    def deliver(
        self,
        team: str,
        user: int,
        episode: str,
        number: int,
        revision: int,
        take: Take | None = None,
    ) -> None:
        # Verify before storage, then verify again after the upload, under the transaction.
        with self.access(team, user, episode) as (db, scope, item):
            shot = db.get(Shot, (episode, number))
            if user not in scope.deliverers or not shot or shot.assignee_id != user:
                raise StoreError(403, "NOT_ASSIGNED", "只能交付自己负责的镜头")
            if shot.revision != revision or shot.status not in ("assigned", "redo"):
                raise conflict()
            if take:
                shot.version += 1
                shot.status = "submitted"
                take.version = shot.version
                db.add(take)
                notify(
                    db,
                    team,
                    user,
                    scope.editors,
                    "delivered",
                    item.title,
                    shot.version,
                    episode,
                    number,
                )

    def review(self, team: str, user: int, episode: str, body: Review) -> None:
        with self.access(team, user, episode) as (db, scope, item):
            if (scope.series_id or body.decision) and user not in scope.editors:
                raise StoreError(403, "DIRECT_ONLY", "仅团队创建者或本集剪辑能标记通过或重做")
            take = db.get(Take, body.take_id)
            if not take or take.episode_id != episode:
                raise NOT_FOUND
            shot = db.get(Shot, (episode, take.number))
            if not shot or shot.version != take.version or body.revision != shot.revision:
                raise conflict()
            if body.mention_id is not None and body.mention_id not in scope.viewers:
                raise NOT_FOUND
            if body.at_ms > take.duration_ms or (not body.message.strip() and not body.decision):
                raise StoreError(422, "INVALID_NOTE", "请填写意见并选择镜头内的时间")
            if body.mention_id is not None:
                notify(
                    db,
                    team,
                    user,
                    {body.mention_id},
                    "mention",
                    item.title,
                    take.version,
                    episode,
                    take.number,
                    body.at_ms,
                )
            if (
                body.decision == "redo"
                and shot.status != "redo"
                and shot.assignee_id in scope.viewers
            ):
                notify(
                    db,
                    team,
                    user,
                    {shot.assignee_id},
                    "redo",
                    item.title,
                    take.version,
                    episode,
                    take.number,
                    body.at_ms,
                )
            if body.decision:
                shot.status = body.decision
            db.add(Note(author_id=user, **body.model_dump(exclude={"revision"})))

    def clip(self, team: str, user: int, take_id: str) -> Take:
        with self.session() as db:
            actor = require_member(db, team, user)
            take = db.scalar(
                select(Take).join(Episode).where(Take.id == take_id, Episode.team_id == team)
            )
            if not take:
                raise NOT_FOUND
            if visible_links(db, actor).get(take.episode_id, "") is None:
                raise NOT_FOUND
            return take
