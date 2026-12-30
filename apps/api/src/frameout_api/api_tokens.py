"""个人 API 令牌：一个人在设置里建的长期凭证，给自己的脚本、流水线、Agent 用。

令牌代表这个人：能读写他的项目、用他的身份调引擎 API。只存哈希，明文只在创建时给一次。
令牌不能再建令牌，也不能用来改账号（这些要正常登录）。
"""

import hashlib
import os
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .limits import optional_limit
from .store import Base, StoreError, User

PREFIX = "fo_pat_"
MAX_TOKENS = 20
MAX_DAYS = 36_500


def _now() -> datetime:
    return datetime.now(UTC)


class EnterpriseIssue(Base):
    """Keep a spent request ID even after the credential itself is deleted."""

    __tablename__ = "enterprise_issues"
    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    identity_id: Mapped[int] = mapped_column(ForeignKey("identities.id"))


class ApiToken(Base):
    __tablename__ = "api_tokens"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    request_id: Mapped[str | None] = mapped_column(String(36), default=None)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))
    used_at: Mapped[datetime | None] = mapped_column(default=None)
    expires_at: Mapped[datetime | None] = mapped_column(default=None)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_api_token(token: str) -> bool:
    return token.startswith(PREFIX)


class ApiTokens:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session
        self.max_days = optional_limit("FRAMEOUT_PAT_MAX_DAYS", MAX_DAYS)
        self.max_tokens = optional_limit("FRAMEOUT_PAT_MAX_PER_USER", MAX_TOKENS) or MAX_TOKENS
        # SQLite reuses deleted row IDs. A delayed revocation could then remove a replacement
        # token. Seed a single counter from existing rows without rebuilding the token table.
        with self.session.begin() as db:
            if db.get_bind().dialect.name == "sqlite":
                db.connection().exec_driver_sql(
                    "CREATE TABLE IF NOT EXISTS api_token_sequence ("
                    "slot INTEGER PRIMARY KEY CHECK (slot = 1), last_id INTEGER NOT NULL)"
                )
                db.connection().exec_driver_sql(
                    "INSERT INTO api_token_sequence (slot, last_id) "
                    "VALUES (1, (SELECT COALESCE(MAX(id), 0) FROM api_tokens)) "
                    "ON CONFLICT(slot) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)"
                )

    def create(
        self,
        user_id: int,
        name: str,
        expires_in_days: int | None = None,
        *,
        receipt: EnterpriseIssue | None = None,
    ) -> tuple[ApiToken, str]:
        days = self.max_days if expires_in_days is None else expires_in_days
        if days is not None and not 1 <= days <= (self.max_days or MAX_DAYS):
            raise StoreError(
                422, "TOKEN_LIFETIME", f"令牌有效期应在 1 到 {self.max_days or MAX_DAYS} 天之间"
            )
        token = PREFIX + secrets.token_urlsafe(32)
        with self.session.begin() as db:
            # Lock before counting, even when there are no token rows yet. SQLite ignores
            # FOR UPDATE, so reserve the writer before the first read in this transaction.
            sqlite = db.get_bind().dialect.name == "sqlite"
            if sqlite:
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            else:
                db.execute(select(User.id).where(User.id == user_id).with_for_update())
            if receipt is not None:
                # The primary key serializes concurrent attempts across instances. Policy errors
                # and interrupted writes roll back the receipt together with the token.
                db.add(receipt)
                try:
                    db.flush()
                except IntegrityError:
                    raise StoreError(
                        409, "REQUEST_ALREADY_USED", "此请求编号已使用，请核对签发状态"
                    ) from None
            now = _now()
            count = db.execute(
                select(func.count(ApiToken.id)).where(
                    ApiToken.user_id == user_id,
                    or_(
                        ApiToken.expires_at.is_(None),
                        ApiToken.expires_at > now.replace(tzinfo=None),
                    ),
                )
            ).scalar_one()
            if count >= self.max_tokens:
                raise StoreError(
                    409,
                    "TOO_MANY_TOKENS",
                    f"每人最多 {self.max_tokens} 个有效 API 令牌，请先删除不用的令牌或等待到期",
                )
            row = ApiToken(
                user_id=user_id,
                name=name,
                request_id=receipt.request_id if receipt is not None else None,
                token_hash=_hash(token),
                created_at=now,
                expires_at=now + timedelta(days=days) if days is not None else None,
            )
            if sqlite:
                # The allocation and the token commit together under the same writer lock.
                row.id = (
                    db.connection()
                    .exec_driver_sql(
                        "UPDATE api_token_sequence SET last_id = last_id + 1 WHERE slot = 1 "
                        "RETURNING last_id"
                    )
                    .scalar_one()
                )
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
            now = _now()
            if row.expires_at is not None and row.expires_at.replace(tzinfo=UTC) <= now:
                raise StoreError(401, "TOKEN_EXPIRED", "API 令牌已过期，请重新创建")
            row.used_at = now
            return row.user_id


class TokenIn(BaseModel, extra="forbid"):
    name: str = Field(min_length=1, max_length=60)
    expires_in_days: int | None = Field(default=None, ge=1, le=MAX_DAYS, strict=True)


class TokenOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    used_at: datetime | None
    expires_at: datetime | None


class TokenMade(TokenOut):
    # 只在创建时返回一次。
    token: str


class TokenList(BaseModel):
    tokens: list[TokenOut]
    max_days: int | None
    can_create: bool
    max_tokens: int | None = None
    server_time: datetime | None = None


def _out(row: ApiToken) -> TokenOut:
    # Both databases return naïve UTC timestamps. Always include an offset for the browser.
    return TokenOut(
        id=row.id,
        name=row.name,
        created_at=row.created_at.replace(tzinfo=UTC),
        used_at=row.used_at.replace(tzinfo=UTC) if row.used_at else None,
        expires_at=row.expires_at.replace(tzinfo=UTC) if row.expires_at else None,
    )


def api_token_routes(tokens: ApiTokens, signed_in: Callable[..., tuple[User, str]]) -> APIRouter:
    # This policy applies only to the personal endpoint. Enterprise issuance has its own auth.
    flag = os.environ.get("FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS", "")
    if flag not in {"", "0", "1"}:
        raise ValueError("FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS 只能留空或填 0、1")
    can_create = flag != "1"
    router = APIRouter(prefix="/me/tokens")
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    def person(me: tuple[User, str]) -> User:
        # 令牌管理要正常登录：一个令牌泄露了，不能用它再造新令牌。
        if is_api_token(me[1]):
            raise StoreError(403, "NEEDS_SIGN_IN", "管理 API 令牌需要正常登录")
        return me[0]

    @router.get("")
    def listed(me: Me) -> TokenList:
        return TokenList(
            tokens=[_out(row) for row in tokens.of(person(me).id)],
            max_days=tokens.max_days,
            can_create=can_create,
            max_tokens=tokens.max_tokens,
            server_time=_now(),
        )

    @router.post("", status_code=201)
    def create(body: TokenIn, me: Me, response: Response) -> TokenMade:
        user = person(me)
        if not can_create:
            raise StoreError(403, "SELF_SERVICE_TOKENS_DISABLED", "管理员已关闭自助创建 API 令牌")
        row, token = tokens.create(user.id, body.name, body.expires_in_days)
        response.headers["Cache-Control"] = "no-store"
        return TokenMade(**_out(row).model_dump(), token=token)

    @router.delete("/{token_id}", status_code=204)
    def remove(token_id: int, me: Me) -> Response:
        tokens.remove(person(me).id, token_id)
        return Response(status_code=204)

    return router
