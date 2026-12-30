"""Only the person creating a share signs in. Viewing uses the opaque link each time."""

import os
import re
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel

from .api_tokens import is_api_token
from .share_page import page
from .shares import MAX_UPLOAD, FilmShare, Shares, missing
from .store import StoreError, User

PRIVATE = {
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; "
        "frame-ancestors 'none'; base-uri 'none'"
    ),
}


class Link(BaseModel):
    id: str
    title: str
    created_at: datetime
    expires_at: datetime | None
    expired: bool
    url: str


class SharePolicy(BaseModel):
    enabled: bool
    max_days: int | None
    max_film_bytes: int


class Links(BaseModel):
    enabled: bool
    shares: list[Link]


def bounds(value: str, size: int) -> tuple[int, int] | None:
    """Normalize a single HTTP byte range. A suffix is counted from EOF."""
    match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", value, flags=re.ASCII | re.IGNORECASE)
    if not match:
        return None
    first, last = match.groups()
    if not first:
        suffix = int(last or 0)
        return (max(0, size - suffix), size - 1) if suffix else None
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    return (start, end) if start <= end else None


def share_routes(shares: Shares, signed_in: Callable[..., Any]) -> APIRouter:
    router = APIRouter()
    Me = Annotated[tuple[User, str], Depends(signed_in)]
    flag = os.getenv("FRAMEOUT_DISABLE_FILM_SHARING", "")
    if flag not in {"", "0", "1"}:
        raise ValueError("FRAMEOUT_DISABLE_FILM_SHARING 只能留空或填 0、1")
    public = os.getenv("FRAMEOUT_PUBLIC_URL", "").rstrip("/")
    parsed = urlsplit(public)
    enabled = bool(
        flag != "1"
        and shares.storage.enabled
        and parsed.scheme in {"https", "http"}
        and parsed.hostname
        and not parsed.username
        and not parsed.query
        and not parsed.fragment
        and not parsed.path
    )

    def signed_owner(me: Me) -> int:
        if is_api_token(me[1]):
            raise StoreError(403, "SESSION_REQUIRED", "请登录帧外账号后管理分享")
        return me[0].id

    Owner = Annotated[int, Depends(signed_owner)]

    def viewable(token: str) -> FilmShare:
        # Check before looking up a title, revealing a file size or opening object storage.
        if not enabled:
            raise missing()
        return shares.shared(token)

    def link(item: FilmShare) -> Link:
        expired = item.expired
        return Link(
            id=item.token,
            title=item.title,
            created_at=item.created_at.replace(tzinfo=UTC),
            expires_at=item.expires_at.replace(tzinfo=UTC) if item.expires_at else None,
            expired=expired,
            url=f"{public}/s/{item.token}" if enabled and not expired else "",
        )

    @router.get("/shares/policy")
    def policy(_owner: Owner) -> SharePolicy:
        return SharePolicy(
            enabled=enabled, max_days=shares.max_days, max_film_bytes=shares.max_film_bytes
        )

    @router.get("/shares")
    def mine(owner: Owner) -> Links:
        return Links(
            enabled=enabled,
            shares=[link(item) for item in shares.mine(owner)],
        )

    @router.post("/shares", status_code=201)
    async def create(request: Request, owner: Owner) -> Link:
        if not enabled:
            if flag == "1":
                raise StoreError(403, "FILM_SHARING_DISABLED", "管理员已暂停成片分享")
            raise StoreError(503, "SHARING_OFF", "请先配置成片分享的公网地址和对象存储")
        length = request.headers.get("content-length", "")
        if not length.isdecimal():
            raise StoreError(411, "SIZE_REQUIRED", "需要上传文件的大小")
        if len(length) > 10 or int(length) > MAX_UPLOAD:
            raise StoreError(413, "SHARE_TOO_LARGE", "分享文件合计不能超过 300 MiB")
        async with request.form(max_files=21, max_fields=4, max_part_size=4096) as form:
            return link(await run_in_threadpool(shares.create, owner, form))

    @router.delete("/shares/{token}", status_code=204)
    def revoke(token: str, owner: Owner, background: BackgroundTasks) -> None:
        background.add_task(shares.revoke(owner, token))

    @router.head("/s/{token}", include_in_schema=False)
    @router.get("/s/{token}", response_class=HTMLResponse)
    def watch(token: str) -> HTMLResponse:
        try:
            share = viewable(token)
        except StoreError:
            return HTMLResponse(page(None), status_code=404, headers=PRIVATE)
        return HTMLResponse(page(share), headers=PRIVATE)

    @router.head("/s/{token}/{index}", include_in_schema=False)
    @router.get("/s/{token}/{index}")
    def media(
        request: Request, token: str, index: int, range: Annotated[str | None, Header()] = None
    ) -> Response:
        share = viewable(token)
        if not 0 <= index < len(share.sizes):
            raise missing()
        size = share.sizes[index]
        headers = {**PRIVATE, "Accept-Ranges": "bytes", "Content-Length": str(size)}
        normalized = None
        if range is not None:
            span = bounds(range, size)
            if span is None:
                return Response(
                    status_code=416, headers={**PRIVATE, "Content-Range": f"bytes */{size}"}
                )
            start, end = span
            headers["Content-Length"] = str(end - start + 1)
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            normalized = f"bytes={start}-{end}"
        status = 206 if normalized else 200
        kind = "image/jpeg" if index else "video/mp4"
        if request.method == "HEAD":
            return Response(status_code=status, headers=headers, media_type=kind)
        stream = shares.storage.open(f"{share.folder}/{index}", normalized)
        return StreamingResponse(stream, status_code=status, headers=headers, media_type=kind)

    return router
