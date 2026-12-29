"""企业后台管理已绑定 OIDC 账号的个人令牌与登录会话。"""

import hmac
import json
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from . import api_tokens
from .api_tokens import ApiToken, ApiTokens, EnterpriseIssue, TokenIn, TokenMade, _out, is_api_token
from .store import Identity, Login, StoreError


class Target(BaseModel, extra="forbid"):
    subject: str = Field(min_length=1, max_length=255)


class Issue(Target, TokenIn):
    pass


class Revoke(Target):
    token_id: int = Field(gt=0, le=2**63 - 1, strict=True)


class RevokeAll(Target):
    scope: Literal["sessions_and_tokens"]


class Receipt(Target):
    request_id: str = Field(
        pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
    )


class IssueOnce(Receipt, TokenIn):
    pass


class IssueState(BaseModel):
    state: Literal["active", "expired", "revoked"]
    expires_at: datetime | None


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate field")
    return fields


def body_schema(model: type[Target]) -> dict[str, object]:
    return {
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": model.model_json_schema()}},
        }
    }


async def strict_target[T: Target](request: Request, model: type[T]) -> T:
    # Preserve duplicate keys for validation. Never reflect rejected payloads in a 422 response.
    media = request.headers.get("content-type", "").split(";")[0].strip().lower()
    try:
        if request.url.query or media != "application/json":
            raise ValueError
        raw = (await request.body()).decode("utf-8")
        target = model.model_validate(json.loads(raw, object_pairs_hook=unique_fields))
        if not target.subject.isprintable() or target.subject.strip() != target.subject:
            raise ValueError
        return target
    except (ValueError, RecursionError):
        if model is RevokeAll:
            raise StoreError(
                422, "INVALID_REVOCATION", "请提供唯一的企业身份并确认撤销全部会话和个人令牌"
            ) from None
        raise StoreError(422, "INVALID_REQUEST", "请核对企业身份和请求参数") from None


async def confirmed_target(request: Request) -> RevokeAll:
    return await strict_target(request, RevokeAll)


async def requested(request: Request) -> IssueOnce:
    return await strict_target(request, IssueOnce)


async def referenced(request: Request) -> Receipt:
    return await strict_target(request, Receipt)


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

    def identity(db: Session, subject: str) -> Identity:
        # Discovery may return the configured issuer with a trailing slash. Never guess
        # between two distinct accounts or fall back to an email or a numeric user id.
        base = issuer.rstrip("/")
        links = list(
            db.scalars(
                select(Identity).where(
                    Identity.issuer.in_([base, base + "/"]), Identity.subject == subject
                )
            )
        )
        if len({link.user_id for link in links}) != 1:
            raise StoreError(404, "NO_IDENTITY", "未找到唯一对应的企业账号，请先用企业账号登录")
        return min(links, key=lambda link: link.id)

    def person(subject: str) -> int:
        with tokens.session() as db:
            return identity(db, subject).user_id

    @router.post("", status_code=201)
    def issue(body: Issue, response: Response) -> TokenMade:
        row, value = tokens.create(person(body.subject), body.name, body.expires_in_days)
        response.headers["Cache-Control"] = "no-store"
        return TokenMade(**_out(row).model_dump(), token=value)

    @router.post("/issue-once", status_code=201, openapi_extra=body_schema(IssueOnce))
    def issue_once(body: Annotated[IssueOnce, Depends(requested)], response: Response) -> TokenMade:
        with tokens.session() as db:
            bound = identity(db, body.subject)
            receipt = EnterpriseIssue(request_id=body.request_id, identity_id=bound.id)
            user_id = bound.user_id
        row, value = tokens.create(user_id, body.name, body.expires_in_days, receipt=receipt)
        response.headers["Cache-Control"] = "no-store"
        return TokenMade(**_out(row).model_dump(), token=value)

    def recipient(db: Session, body: Receipt) -> int:
        bound = identity(db, body.subject)
        issued = db.get(EnterpriseIssue, body.request_id)
        if not issued or issued.identity_id != bound.id:
            raise StoreError(404, "NO_RECEIPT", "未找到该企业身份的签发记录")
        return bound.user_id

    @router.post("/status", openapi_extra=body_schema(Receipt))
    def status(body: Annotated[Receipt, Depends(referenced)], response: Response) -> IssueState:
        response.headers["Cache-Control"] = "no-store"
        with tokens.session() as db:
            user_id = recipient(db, body)
            row = db.scalar(
                select(ApiToken).where(
                    ApiToken.user_id == user_id, ApiToken.request_id == body.request_id
                )
            )
            if not row:
                return IssueState(state="revoked", expires_at=None)
            until = _out(row).expires_at
            expired = until is not None and until <= api_tokens._now()
            return IssueState(state="expired" if expired else "active", expires_at=until)

    @router.post("/revoke-request", status_code=204, openapi_extra=body_schema(Receipt))
    def revoke_request(body: Annotated[Receipt, Depends(referenced)]) -> Response:
        with tokens.session.begin() as db:
            user_id = recipient(db, body)
            db.execute(
                delete(ApiToken).where(
                    ApiToken.user_id == user_id, ApiToken.request_id == body.request_id
                )
            )
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.post("/revoke", status_code=204)
    def revoke(body: Revoke) -> Response:
        tokens.remove(person(body.subject), body.token_id)
        return Response(status_code=204)

    @router.post(
        "/revoke-all",
        status_code=204,
        openapi_extra=body_schema(RevokeAll),
    )
    def revoke_all(target: Annotated[RevokeAll, Depends(confirmed_target)]) -> Response:
        with tokens.session.begin() as db:
            user_id = identity(db, target.subject).user_id
            db.execute(delete(Login).where(Login.user_id == user_id))
            db.execute(delete(ApiToken).where(ApiToken.user_id == user_id))
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    return router
