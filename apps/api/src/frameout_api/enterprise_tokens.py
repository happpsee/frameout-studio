"""企业后台为已经登录过的 OIDC 用户代发或撤销个人令牌。"""

import hmac
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from .api_tokens import ApiTokens, TokenIn, TokenMade, _out, is_api_token
from .store import Identity, StoreError


class Target(BaseModel, extra="forbid"):
    subject: str = Field(min_length=1, max_length=255)


class Issue(Target, TokenIn):
    pass


class Revoke(Target):
    token_id: int = Field(gt=0, le=2**63 - 1, strict=True)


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

    def person(subject: str) -> int:
        # Discovery may return the configured issuer with a trailing slash. Never guess
        # between two distinct accounts or fall back to an email or a numeric user id.
        base = issuer.rstrip("/")
        with tokens.session() as db:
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

    @router.post("", status_code=201)
    def issue(body: Issue, response: Response) -> TokenMade:
        row, value = tokens.create(person(body.subject), body.name, body.expires_in_days)
        response.headers["Cache-Control"] = "no-store"
        return TokenMade(**_out(row).model_dump(), token=value)

    @router.post("/revoke", status_code=204)
    def revoke(body: Revoke) -> Response:
        tokens.remove(person(body.subject), body.token_id)
        return Response(status_code=204)

    return router
