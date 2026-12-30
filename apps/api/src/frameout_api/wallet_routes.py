"""Balance transfers and spending limits require an interactive account session."""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from .api_tokens import is_api_token
from .store import StoreError, User
from .wallet import Statement, Wallet


class Transfer(BaseModel):
    amount_fen: int = Field(gt=0, le=100_000_000, strict=True)
    request_id: str = Field(pattern=r"^[\w-]{8,64}$")


class Budget(BaseModel):
    membership_id: str | None = None
    limit_fen: int = Field(ge=0, le=100_000_000, strict=True)


def person(me: tuple[User, str]) -> int:
    if is_api_token(me[1]):
        raise StoreError(403, "SESSION_REQUIRED", "使用团队钱包需要登录帧外账号")
    return me[0].id


def wallet_routes(wallet: Wallet, signed_in: Callable[..., tuple[User, str]]) -> APIRouter:
    router = APIRouter(prefix="/teams/{team}/wallet")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    @router.get("")
    def statement(team: str, me: Me) -> Statement:
        return wallet.statement(team, person(me))

    @router.post("/transfers")
    def transfer(team: str, me: Me, body: Transfer) -> Statement:
        user = person(me)
        wallet.transfer(team, user, body.amount_fen, body.request_id)
        return wallet.statement(team, user)

    @router.patch("/members/{member_id}")
    def allow(team: str, me: Me, member_id: int, body: Budget) -> Statement:
        user = person(me)
        wallet.allow(team, user, member_id, body.limit_fen, body.membership_id)
        return wallet.statement(team, user)

    return router
