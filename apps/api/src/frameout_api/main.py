"""帧外后端的 FastAPI 应用：帧外账号、登录、余额与付费调用的预扣结算、团队。

只供 BFF（apps/server）在内网调用，不直接对浏览器开放：除健康检查外，每个请求都要带上
BFF 和后端共享的内部令牌（X-Internal-Token）。用户的登录凭证由 BFF 原样转来（Bearer）。
"""

import hmac
import os
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from .api_tokens import ApiTokens, api_token_routes, is_api_token
from .enterprise_tokens import enterprise_routes
from .episode_routes import episode_routes
from .library_routes import library_routes
from .oidc import Oidc, oidc_from_env, oidc_routes, registration_disabled_from_env
from .orders import Orders
from .payment_routes import payment_routes
from .payments import Channel, channels_from_env
from .series_routes import series_routes
from .share_routes import share_routes
from .shares import Shares
from .store import Store, StoreError, User
from .team_episodes import Episodes
from .team_library import TeamLibrary
from .team_notices import Notices
from .team_routes import team_routes
from .team_series import SeriesLibrary
from .teams import Teams
from .video_store import VideoStore
from .wallet import TeamBilling, Wallet
from .wallet_routes import person, wallet_routes


class Health(BaseModel):
    status: Literal["ok"]


class Credentials(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)
    password: str = Field(min_length=8, max_length=200)


class Account(BaseModel):
    id: int
    email: str
    balance_fen: int


class Signed(BaseModel):
    account: Account
    token: str


class EntryOut(BaseModel):
    amount_fen: int
    kind: str
    detail: str
    created_at: datetime


class HoldIn(BaseModel):
    model_config = {"extra": "forbid"}
    amount_fen: int = Field(ge=0, le=100_000)
    detail: str = Field(default="", max_length=200)


class TeamHoldIn(HoldIn):
    team_billing: TeamBilling


class HoldOut(BaseModel):
    hold_id: int
    balance_fen: int


class SettleIn(BaseModel):
    amount_fen: int | None = Field(default=None, ge=0)


class Balance(BaseModel):
    balance_fen: int


class TaskIn(BaseModel):
    task: str = Field(min_length=1, max_length=200)


class FinishIn(BaseModel):
    ok: bool


class StaleHold(BaseModel):
    hold_id: int
    task: str | None


def create_app(
    database_url: str | None = None,
    internal_token: str | None = None,
    media_dir: Path | None = None,
    channels: dict[str, Channel] | None = None,
    oidc: Oidc | None = None,
) -> FastAPI:
    registration_disabled = registration_disabled_from_env()
    store = Store(
        database_url or os.environ.get("FRAMEOUT_DATABASE_URL", "sqlite:///./frameout.db")
    )
    api_tokens = ApiTokens(store.session)
    secret = internal_token or os.environ.get("FRAMEOUT_INTERNAL_TOKEN", "")
    app = FastAPI(title="FRAMEOUT API", version="2.1.0")
    app.state.store = store

    @app.exception_handler(StoreError)
    def store_error(_request: Request, error: StoreError) -> JSONResponse:
        return JSONResponse(
            {"error": {"code": error.code, "message": error.message}}, status_code=error.status
        )

    def internal(x_internal_token: Annotated[str, Header()] = "") -> None:
        if not secret or not hmac.compare_digest(x_internal_token, secret):
            raise StoreError(403, "INTERNAL_ONLY", "只接受帧外服务端的请求")

    def signed_in(authorization: Annotated[str, Header()] = "") -> tuple[User, str]:
        token = authorization.removeprefix("Bearer ").strip()
        if not token:
            raise StoreError(401, "SIGNED_OUT", "先登录帧外账号")
        if is_api_token(token):
            return store.user(api_tokens.user_id_of(token)), token
        return store.user_of(token), token

    Internal = Depends(internal)
    app.include_router(api_token_routes(api_tokens, signed_in), dependencies=[Internal])
    app.include_router(
        share_routes(Shares(store.session, VideoStore("shares/")), signed_in),
        dependencies=[Internal],
    )
    wallet = Wallet(store)
    app.include_router(wallet_routes(wallet, signed_in), dependencies=[Internal])
    app.include_router(
        series_routes(SeriesLibrary(store.session), Notices(store.session), signed_in),
        dependencies=[Internal],
    )
    teams = Teams(store.session)
    app.include_router(team_routes(teams, signed_in), dependencies=[Internal])
    media = media_dir or Path(os.environ.get("FRAMEOUT_MEDIA_DIR", "./team-media"))
    app.include_router(
        episode_routes(Episodes(store.session), media, signed_in), dependencies=[Internal]
    )
    app.include_router(
        library_routes(TeamLibrary(store.session, media), signed_in), dependencies=[Internal]
    )
    app.include_router(
        payment_routes(
            store,
            Orders(store.session),
            channels if channels is not None else channels_from_env(),
            signed_in,
        ),
        dependencies=[Internal],
    )
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    def account(user: User) -> Account:
        return Account(id=user.id, email=user.email, balance_fen=store.balance(user.id))

    if oidc is None and (found := oidc_from_env()):
        oidc = Oidc(found)
    app.include_router(
        enterprise_routes(
            api_tokens,
            oidc.settings.issuer if oidc else "",
            os.environ.get("FRAMEOUT_TOKEN_OPERATOR", ""),
            secret,
        ),
        dependencies=[Internal],
    )
    app.include_router(
        oidc_routes(
            store,
            oidc,
            lambda user, token: Signed(account=account(user), token=token).model_dump(),
            teams.join_invited,
            registration_disabled=registration_disabled,
        ),
        dependencies=[Internal],
    )

    @app.get("/health")
    def health() -> Health:
        return Health(status="ok")

    @app.get("/ready", dependencies=[Internal])
    def ready() -> Health:
        try:
            with store.session() as db:
                db.execute(select(User.id).limit(1))
        except SQLAlchemyError as error:
            raise StoreError(503, "NOT_READY", "账号服务暂不可用") from error
        return Health(status="ok")

    @app.post("/accounts", status_code=201, dependencies=[Internal])
    def register(body: Credentials) -> Signed:
        if oidc and oidc.settings.registration_disabled:
            raise StoreError(403, "OIDC_ONLY", "这台帧外只能用企业账号登录")
        if registration_disabled:
            raise StoreError(
                403, "REGISTRATION_DISABLED", "本站已关闭邮箱密码注册，已有账号仍可登录"
            )
        user, token = store.register(body.email, body.password)
        teams.join_invited(user)
        return Signed(account=account(user), token=token)

    @app.post("/sessions", dependencies=[Internal])
    def login(body: Credentials) -> Signed:
        if oidc and oidc.settings.password_disabled:
            raise StoreError(403, "OIDC_ONLY", "这台帧外只能用企业账号登录")
        user, token = store.login(body.email, body.password)
        return Signed(account=account(user), token=token)

    @app.delete("/sessions", status_code=204, dependencies=[Internal])
    def logout(me: Me) -> Response:
        store.logout(me[1])
        return Response(status_code=204)

    @app.get("/me", dependencies=[Internal])
    def me(me: Me) -> Account:
        return account(me[0])

    @app.get("/me/entries", dependencies=[Internal])
    def entries(me: Me) -> list[EntryOut]:
        return [
            EntryOut(amount_fen=e.amount_fen, kind=e.kind, detail=e.detail, created_at=e.created_at)
            for e in store.history(me[0].id)
        ]

    @app.post("/holds/team", status_code=201, dependencies=[Internal])
    def team_hold(body: TeamHoldIn, me: Me) -> HoldOut:
        hold_id, available = wallet.reserve(
            person(me), body.team_billing, body.amount_fen, body.detail
        )
        return HoldOut(hold_id=hold_id, balance_fen=available)

    @app.post("/holds", status_code=201, dependencies=[Internal])
    def hold(body: HoldIn, me: Me) -> HoldOut:
        held = store.hold(me[0].id, body.amount_fen, body.detail)
        return HoldOut(hold_id=held.id, balance_fen=store.balance(me[0].id))

    @app.post("/holds/{hold_id}/settle", dependencies=[Internal])
    def settle(hold_id: int, body: SettleIn) -> Balance:
        return Balance(balance_fen=store.settle(hold_id, body.amount_fen))

    @app.post("/holds/{hold_id}/void", status_code=204, dependencies=[Internal])
    def void(hold_id: int) -> Response:
        store.void(hold_id)
        return Response(status_code=204)

    @app.post("/holds/{hold_id}/task", status_code=204, dependencies=[Internal])
    def wait_for_task(hold_id: int, body: TaskIn) -> Response:
        store.wait_for_task(hold_id, body.task)
        return Response(status_code=204)

    @app.post("/tasks/finish", dependencies=[Internal])
    def finish_task(body: FinishIn, task: str) -> dict[str, bool]:
        return {"closed": store.finish_task(task, body.ok)}

    @app.get("/holds/stale", dependencies=[Internal])
    def stale_holds(minutes: int = 30, after: int = 0) -> list[StaleHold]:
        return [StaleHold(hold_id=h.id, task=h.task) for h in store.stale_holds(minutes, after)]

    @app.get("/me/tasks", status_code=204, dependencies=[Internal])
    def own_task(task: str, me: Me) -> Response:
        if not store.owns_task(me[0].id, task):
            raise StoreError(404, "NO_TASK", "没有这个任务")
        return Response(status_code=204)

    return app
