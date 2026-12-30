"""企业单点登录（OpenID Connect）：授权码 + PKCE + state + nonce，签发方从 .well-known 发现。

浏览器只经过 Express：/api/account/oidc/start 拿到跳转地址，身份提供方回到
/api/account/oidc/callback，Express 再把 code 和 state 转到这里。这里换 token、验 ID Token，
把身份（签发方 + sub）对应到帧外用户，返回和邮箱登录一样的登录凭证。
"""

import os
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import requests
from authlib.common.errors import AuthlibBaseError
from authlib.integrations.requests_client import OAuth2Session
from fastapi import APIRouter, Depends
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from pydantic import BaseModel, Field
from sqlalchemy import delete

from .store import PendingSignIn, Store, StoreError, User

SIGN_IN_MINUTES = 10
CALLBACK_PATH = "/api/account/oidc/callback"
# 只接受非对称签名：客户端密钥不能用来伪造 ID Token。
ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "ES256", "ES384", "EdDSA"]


@dataclass(frozen=True)
class OidcSettings:
    issuer: str
    client_id: str
    client_secret: str
    redirect_uri: str
    name: str = ""
    only: bool = False
    password_disabled: bool = False
    provisioning_disabled: bool = False

    @property
    def registration_disabled(self) -> bool:
        return self.only or self.password_disabled


def _flag(env: Mapping[str, str], name: str) -> bool:
    value = env.get(name, "")
    if value not in {"", "0", "1"}:
        raise ValueError(f"{name} 只能留空或填 0、1")
    return value == "1"


def registration_disabled_from_env() -> bool:
    """A site may close email/password registration without configuring OIDC."""
    return _flag(os.environ, "FRAMEOUT_DISABLE_REGISTRATION")


def oidc_from_env(env: Mapping[str, str] | None = None) -> OidcSettings | None:
    """签发方、客户端 ID、密钥和对外地址都配了才开启。"""
    env = env if env is not None else os.environ
    issuer = env.get("FRAMEOUT_OIDC_ISSUER", "").rstrip("/")
    client_id = env.get("FRAMEOUT_OIDC_CLIENT_ID", "")
    secret = env.get("FRAMEOUT_OIDC_CLIENT_SECRET", "")
    public = env.get("FRAMEOUT_PUBLIC_URL", "").rstrip("/")
    only = _flag(env, "FRAMEOUT_OIDC_ONLY")
    password_disabled = _flag(env, "FRAMEOUT_OIDC_DISABLE_PASSWORD")
    provisioning_disabled = _flag(env, "FRAMEOUT_OIDC_DISABLE_PROVISIONING")
    if not all(item.strip() for item in (issuer, client_id, secret, public)):
        if only or password_disabled or provisioning_disabled:
            raise ValueError("启用企业登录限制时需完整配置 FRAMEOUT_OIDC 和 FRAMEOUT_PUBLIC_URL")
        return None
    return OidcSettings(
        issuer=issuer,
        client_id=client_id,
        client_secret=secret,
        redirect_uri=public + CALLBACK_PATH,
        name=env.get("FRAMEOUT_OIDC_NAME", ""),
        only=only,
        password_disabled=password_disabled,
        provisioning_disabled=provisioning_disabled,
    )


class Oidc:
    """一个身份提供方。`adapter` 只在测试里给，换掉真实网络。"""

    def __init__(
        self, settings: OidcSettings, adapter: requests.adapters.BaseAdapter | None = None
    ) -> None:
        self.settings = settings
        self.adapter = adapter
        self._discovered: dict[str, Any] | None = None

    def session(self) -> OAuth2Session:
        s = self.settings
        client = OAuth2Session(
            s.client_id,
            s.client_secret,
            scope="openid email profile",
            redirect_uri=s.redirect_uri,
            code_challenge_method="S256",
        )
        if self.adapter:
            client.mount("https://", self.adapter)
            client.mount("http://", self.adapter)
        return client

    def _get(self, url: str) -> Any:
        with self.session() as client:
            answer = client.get(url, timeout=10, withhold_token=True)
            answer.raise_for_status()
            return answer.json()

    def discovery(self) -> dict[str, Any]:
        if self._discovered is None:
            try:
                found = self._get(self.settings.issuer + "/.well-known/openid-configuration")
            except (requests.RequestException, ValueError):
                found = None
            if not isinstance(found, dict) or found.get("issuer", "").rstrip("/") != (
                self.settings.issuer
            ):
                raise StoreError(
                    502, "OIDC_UNREACHABLE", "连不上企业登录服务或配置不对，请联系管理员"
                )
            self._discovered = found
        return self._discovered

    def authorization_url(self, state: str, verifier: str, nonce: str) -> str:
        endpoint = self.discovery()["authorization_endpoint"]
        with self.session() as client:
            url, _ = client.create_authorization_url(
                endpoint, state=state, code_verifier=verifier, nonce=nonce
            )
            return str(url)

    def claims(self, code: str, verifier: str, nonce: str) -> dict[str, Any]:
        """用 code 换 token，验 ID Token 的签名、签发方、受众、有效期和 nonce。"""
        found = self.discovery()
        try:
            with self.session() as client:
                token = client.fetch_token(
                    found["token_endpoint"], code=code, code_verifier=verifier, timeout=10
                )
            keys = KeySet.import_key_set(self._get(found["jwks_uri"]))
            decoded = jwt.decode(token["id_token"], keys, algorithms=ALGORITHMS)
            jwt.JWTClaimsRegistry(
                leeway=60,
                iss={"essential": True, "value": found["issuer"]},
                aud={"essential": True, "value": self.settings.client_id},
                sub={"essential": True},
                exp={"essential": True},
                nonce={"essential": True, "value": nonce},
            ).validate(decoded.claims)
        except (
            AuthlibBaseError,
            JoseError,
            KeyError,
            ValueError,
            requests.RequestException,
        ) as error:
            raise StoreError(401, "OIDC_REFUSED", "企业账号登录没有通过，请重试") from error
        return decoded.claims


class Started(BaseModel):
    url: str
    state: str


class CallbackIn(BaseModel):
    state: str = Field(min_length=1, max_length=64)
    code: str = Field(min_length=1, max_length=2000)


class OidcConfig(BaseModel):
    enabled: bool
    name: str
    # Historical field for password registration. It can be true even with OIDC off.
    only: bool
    password_disabled: bool = False
    # Omitted by default so existing clients retain their original response shape.
    provisioning_disabled: bool | None = None


def oidc_routes(
    store: Store,
    oidc: Oidc | None,
    signed: Callable[[User, str], dict[str, Any]],
    on_new_user: Callable[[User], None],
    *,
    registration_disabled: bool,
) -> APIRouter:
    router = APIRouter(prefix="/oidc")

    def configured() -> Oidc:
        if oidc is None:
            raise StoreError(404, "OIDC_OFF", "这台帧外没有配置企业账号登录")
        return oidc

    Provider = Annotated[Oidc, Depends(configured)]

    @router.get("/config", response_model_exclude_none=True)
    def config() -> OidcConfig:
        if oidc is None:
            return OidcConfig(enabled=False, name="", only=registration_disabled)
        return OidcConfig(
            enabled=True,
            name=oidc.settings.name,
            only=registration_disabled or oidc.settings.registration_disabled,
            password_disabled=oidc.settings.password_disabled,
            provisioning_disabled=oidc.settings.provisioning_disabled or None,
        )

    @router.post("/start")
    def start(provider: Provider) -> Started:
        state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(64)
        url = provider.authorization_url(state, verifier, nonce)
        now = datetime.now(UTC)
        with store.session.begin() as db:
            # 顺手清掉没回来的旧登录。
            db.execute(delete(PendingSignIn).where(PendingSignIn.expires_at < now))
            db.add(
                PendingSignIn(
                    state=state,
                    verifier=verifier,
                    nonce=nonce,
                    expires_at=now + timedelta(minutes=SIGN_IN_MINUTES),
                )
            )
        return Started(url=url, state=state)

    @router.post("/callback")
    def callback(body: CallbackIn, provider: Provider) -> dict[str, Any]:
        # 每个 state 只能用一次，过期的也作废。
        with store.session.begin() as db:
            pending = db.get(PendingSignIn, body.state)
            if pending:
                db.delete(pending)
        if not pending or pending.expires_at.replace(tzinfo=UTC) < datetime.now(UTC):
            raise StoreError(400, "OIDC_BAD_STATE", "这次登录已失效，请重新点「用企业账号登录」")
        claims = provider.claims(body.code, pending.verifier, pending.nonce)
        email = claims.get("email")
        if not isinstance(email, str) or "@" not in email:
            raise StoreError(400, "OIDC_NO_EMAIL", "企业账号没有提供邮箱，请联系管理员")
        user, token, created = store.sign_in_identity(
            str(claims["iss"]),
            str(claims["sub"]),
            email,
            claims.get("email_verified") is True,
            allow_create=not provider.settings.provisioning_disabled,
        )
        if created:
            on_new_user(user)
        return signed(user, token)

    return router
