"""分集的团队接口。授权在每次交付、取片、留言时检查，成片页不读项目文件。"""

import os
import secrets
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Form, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel

from .limits import optional_limit
from .store import StoreError, User
from .team_episodes import Assign, Cut, EpisodeIn, EpisodeOut, Episodes, Review, Take
from .team_series import require_member
from .video_store import VideoStore

MIB = 1024 * 1024
MAX_SECONDS = 900


class DeliveryPolicy(BaseModel):
    enabled: bool
    max_bytes: int
    max_duration_ms: int


def delivery_policy() -> DeliveryPolicy:
    flag = os.getenv("FRAMEOUT_DISABLE_TEAM_DELIVERY", "")
    if flag not in {"", "0", "1"}:
        raise ValueError("FRAMEOUT_DISABLE_TEAM_DELIVERY 只能留空或填 0、1")
    size = optional_limit("FRAMEOUT_TEAM_CLIP_MAX_MIB", 100) or 100
    seconds = optional_limit("FRAMEOUT_TEAM_CLIP_MAX_SECONDS", MAX_SECONDS) or MAX_SECONDS
    return DeliveryPolicy(enabled=flag != "1", max_bytes=size * MIB, max_duration_ms=seconds * 1000)


def video_kind(file: UploadFile, policy: DeliveryPolicy) -> str:
    if not file.size or file.size > policy.max_bytes:
        raise StoreError(413, "CLIP_SIZE", f"请交付 {policy.max_bytes // MIB} MiB 内的视频")
    head = file.file.read(64)
    file.file.seek(0)
    if head.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in head:
        return "video/webm"
    if (
        len(head) >= 16
        and head[4:8] == b"ftyp"
        and head[8:12]
        in (b"isom", b"iso2", b"iso5", b"iso6", b"avc1", b"mp41", b"mp42", b"M4V ", b"dash")
    ):
        return "video/mp4"
    raise StoreError(422, "INVALID_CLIP", "请选择 MP4 或 WebM 视频")


def episode_routes(episodes: Episodes, media: Path, signed_in: Callable[..., Any]) -> APIRouter:
    router = APIRouter(prefix="/teams/{team_id}")
    Me = Annotated[tuple[User, str], Depends(signed_in)]
    videos = VideoStore("teams/")
    root = media / "episodes"
    policy = delivery_policy()

    @router.get("/delivery-policy")
    def settings(team_id: str, me: Me) -> DeliveryPolicy:
        with episodes.session() as db:
            require_member(db, team_id, me[0].id)
        return policy

    @router.get("/episodes")
    def listing(team_id: str, me: Me) -> list[EpisodeOut]:
        return episodes.list(team_id, me[0].id)

    @router.post("/episodes", status_code=201)
    def create(team_id: str, body: EpisodeIn, me: Me) -> Cut:
        episode = episodes.save(team_id, me[0].id, body)
        return episodes.read(team_id, me[0].id, episode)

    @router.patch("/episodes/{episode}")
    def update(team_id: str, episode: str, body: EpisodeIn, me: Me) -> Cut:
        episodes.save(team_id, me[0].id, body, episode)
        return episodes.read(team_id, me[0].id, episode)

    @router.get("/episodes/{episode}")
    def show(team_id: str, episode: str, me: Me) -> Cut:
        return episodes.read(team_id, me[0].id, episode)

    @router.post("/episodes/{episode}/assign")
    def assign(team_id: str, episode: str, body: Assign, me: Me) -> Cut:
        episodes.assign(team_id, me[0].id, episode, body)
        return episodes.read(team_id, me[0].id, episode)

    @router.post("/episodes/{episode}/review")
    def review(team_id: str, episode: str, body: Review, me: Me) -> Cut:
        episodes.review(team_id, me[0].id, episode, body)
        return episodes.read(team_id, me[0].id, episode)

    @router.post("/episodes/{episode}/deliver", status_code=201)
    def deliver(
        team_id: str,
        episode: str,
        me: Me,
        video: UploadFile,
        number: Annotated[int, Form(ge=1, le=9999)],
        revision: Annotated[int, Form(ge=1)],
        duration_ms: Annotated[int, Form(ge=1)],
    ) -> Cut:
        user = me[0].id
        episodes.deliver(team_id, user, episode, number, revision)
        if not policy.enabled:
            raise StoreError(403, "DELIVERY_DISABLED", "当前站点已暂停团队镜头交付")
        if duration_ms > policy.max_duration_ms:
            raise StoreError(
                422, "CLIP_DURATION", f"请交付 {policy.max_duration_ms // 1000} 秒内的视频"
            )
        take = Take(
            id=secrets.token_hex(16),
            episode_id=episode,
            number=number,
            author_id=user,
            kind=video_kind(video, policy),
            duration_ms=duration_ms,
        )
        key = f"{team_id}/{take.id}"
        path = root / key
        if videos.enabled:
            videos.put(key, video.file, take.kind)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
        try:
            if not videos.enabled:
                with path.open("xb") as output:
                    shutil.copyfileobj(video.file, output)
            episodes.deliver(team_id, user, episode, number, revision, take)
        except Exception:
            if videos.enabled:
                videos.delete(key)
            else:
                path.unlink(missing_ok=True)
            raise
        return episodes.read(team_id, user, episode)

    @router.get("/clips/{take_id}/video")
    def video(team_id: str, take_id: str, me: Me) -> Response:
        take = episodes.clip(team_id, me[0].id, take_id)
        key = f"{team_id}/{take.id}"
        path = root / key
        headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
        if path.is_file():
            return FileResponse(path, media_type=take.kind, headers=headers)
        if videos.enabled:
            return StreamingResponse(videos.open(key), media_type=take.kind, headers=headers)
        raise StoreError(404, "NO_CLIP", "视频暂不可用")

    return router
