"""企业后台管理已绑定 OIDC 账号的个人令牌与登录会话。"""

import hmac
import json
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .api_tokens import ApiToken, ApiTokens, TokenIn, TokenMade, _out, is_api_token
from .store import Identity, Login, StoreError


class Target(BaseModel, extra="forbid"):
    subject: str = Field(min_length=1, max_length=255)


class Issue(Target, TokenIn):
    pass


class Revoke(Target):
    token_id: int = Field(gt=0, le=2**63 - 1, strict=True)


class RevokeAll(Target):
    scope: Literal["sessions_and_tokens"]


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate field")
    return fields


async def confirmed_target(request: Request) -> RevokeAll:
    # Preserve duplicate keys for validation. Never reflect rejected payloads in a 422 response.
    media = request.headers.get("content-type", "").split(";")[0].strip().lower()
    try:
        if request.url.query or media != "application/json":
            raise ValueError
        raw = (await request.body()).decode("utf-8")
        target = RevokeAll.model_validate(json.loads(raw, object_pairs_hook=unique_fields))
        if not target.subject.isprintable() or target.subject.strip() != target.subject:
            raise ValueError
        return target
    except (ValueError, RecursionError):
        raise StoreError(
            422, "INVALID_REVOCATION", "请提供唯一的企业身份并确认撤销全部会话和个人令牌"
        ) from None


def enterprise_routes(
    tokens: ApiTokens, issuer: str, operator: str, internal_secret: str
) -> APIRouter:
    enabled = (
        issuer
        and len(operator) >= 32
        and operator.isascii()
        and not any(c.isspace() for c in operator)
        and not is_api_token(operator)
        and operator != internal_secret
    )

    def authorize(authorization: Annotated[str, Header()] = "") -> None:
        if not enabled:
            raise StoreError(404, "PROVISIONING_OFF", "未启用企业代发令牌")
        if not hmac.compare_digest(authorization.encode(), f"Bearer {operator}".encode()):
            raise StoreError(403, "OPERATOR_ONLY", "请使用专用的企业运维令牌")

    router = APIRouter(prefix="/enterprise/tokens", dependencies=[Depends(authorize)])

    def owner(db: Session, subject: str) -> int:
        # Discovery may return the configured issuer with a trailing slash. Never guess
        # between two distinct accounts or fall back to an email or a numeric user id.
        base = issuer.rstrip("/")
        owners = set(
            db.scalars(
                select(Identity.user_id).where(
                    Identity.issuer.in_([base, base + "/"]), Identity.subject == subject
                )
            )
        )
        if len(owners) != 1:
            raise StoreError(404, "NO_IDENTITY", "未找到唯一对应的企业账号，请先用企业账号登录")
        return owners.pop()

    def person(subject: str) -> int:
        with tokens.session() as db:
            return owner(db, subject)

    @router.post("", status_code=201)
    def issue(body: Issue, response: Response) -> TokenMade:
        row, value = tokens.create(person(body.subject), body.name, body.expires_in_days)
        response.headers["Cache-Control"] = "no-store"
        return TokenMade(**_out(row).model_dump(), token=value)

    @router.post("/revoke", status_code=204)
    def revoke(body: Revoke) -> Response:
        tokens.remove(person(body.subject), body.token_id)
        return Response(status_code=204)

    @router.post(
        "/revoke-all",
        status_code=204,
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"application/json": {"schema": RevokeAll.model_json_schema()}},
            }
        },
    )
    def revoke_all(target: Annotated[RevokeAll, Depends(confirmed_target)]) -> Response:
        with tokens.session.begin() as db:
            user_id = owner(db, target.subject)
            db.execute(delete(Login).where(Login.user_id == user_id))
            db.execute(delete(ApiToken).where(ApiToken.user_id == user_id))
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    return router
