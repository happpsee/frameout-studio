"""个人 API 令牌：一个人在设置里建的长期凭证，给自己的脚本、流水线、Agent 用。

令牌代表这个人：能读写他的项目、用他的身份调引擎 API。只存哈希，明文只在创建时给一次。
令牌不能再建令牌，也不能用来改账号（这些要正常登录）。
"""

import hashlib
import secrets
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, select
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, StoreError, User

PREFIX = "fo_pat_"
MAX_TOKENS = 20


class ApiToken(Base):
    __tablename__ = "api_tokens"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))
    used_at: Mapped[datetime | None] = mapped_column(default=None)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_api_token(token: str) -> bool:
    return token.startswith(PREFIX)


class ApiTokens:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    def create(self, user_id: int, name: str) -> tuple[ApiToken, str]:
        token = PREFIX + secrets.token_urlsafe(32)
        with self.session.begin() as db:
            count = len(list(db.scalars(select(ApiToken.id).where(ApiToken.user_id == user_id))))
            if count >= MAX_TOKENS:
                raise StoreError(409, "TOO_MANY_TOKENS", f"最多 {MAX_TOKENS} 个令牌，先删掉不用的")
            row = ApiToken(user_id=user_id, name=name, token_hash=_hash(token))
            db.add(row)
            db.flush()
            db.expunge(row)
            return row, token

    def of(self, user_id: int) -> list[ApiToken]:
        with self.session() as db:
            return list(
                db.scalars(
                    select(ApiToken).where(ApiToken.user_id == user_id).order_by(ApiToken.id)
                )
            )

    def remove(self, user_id: int, token_id: int) -> None:
        with self.session.begin() as db:
            row = db.get(ApiToken, token_id)
            if not row or row.user_id != user_id:
                raise StoreError(404, "NO_TOKEN", "没有这个令牌")
            db.delete(row)

    def user_id_of(self, token: str) -> int:
        with self.session.begin() as db:
            row = db.scalar(select(ApiToken).where(ApiToken.token_hash == _hash(token)))
            if not row:
                raise StoreError(401, "SIGNED_OUT", "API 令牌无效或已删除")
            row.used_at = datetime.now(UTC)
            return row.user_id


class TokenIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class TokenOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    used_at: datetime | None


class TokenMade(TokenOut):
    # 只在创建时返回一次。
    token: str


class TokenList(BaseModel):
    tokens: list[TokenOut]


def _out(row: ApiToken) -> TokenOut:
    return TokenOut(id=row.id, name=row.name, created_at=row.created_at, used_at=row.used_at)


def api_token_routes(tokens: ApiTokens, signed_in: Callable[..., tuple[User, str]]) -> APIRouter:
    router = APIRouter(prefix="/me/tokens")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    def person(me: tuple[User, str]) -> User:
        # 令牌管理要正常登录：一个令牌泄露了，不能用它再造新令牌。
        if is_api_token(me[1]):
            raise StoreError(403, "NEEDS_SIGN_IN", "管理 API 令牌需要正常登录")
        return me[0]

    @router.get("")
    def listed(me: Me) -> TokenList:
        return TokenList(tokens=[_out(row) for row in tokens.of(person(me).id)])

    @router.post("", status_code=201)
    def create(body: TokenIn, me: Me) -> TokenMade:
        row, token = tokens.create(person(me).id, body.name)
        return TokenMade(**_out(row).model_dump(), token=token)

    @router.delete("/{token_id}", status_code=204)
    def remove(token_id: int, me: Me) -> Response:
        tokens.remove(person(me).id, token_id)
        return Response(status_code=204)

    return router
