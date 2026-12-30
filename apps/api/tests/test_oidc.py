import base64
import hashlib
import json
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
import requests
from fastapi.testclient import TestClient
from joserfc import jwt
from joserfc.jwk import RSAKey

from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings

INTERNAL = {"X-Internal-Token": "internal"}
ISSUER = "https://idp.example.test"


class FakeIssuer(requests.adapters.BaseAdapter):
    """An identity provider on no network: discovery, keys, and a token endpoint checking PKCE."""

    def __init__(self) -> None:
        super().__init__()
        self.key = RSAKey.generate_key(2048, parameters={"kid": "k1"})
        self.signer = self.key
        self.challenge = ""
        self.claims: dict[str, Any] = {}

    def id_token(self) -> str:
        now = int(time.time())
        claims = {"iss": ISSUER, "aud": "frameout", "iat": now, "exp": now + 300, **self.claims}
        return jwt.encode({"alg": "RS256", "kid": "k1"}, claims, self.signer)

    def send(self, request: requests.PreparedRequest, *args: Any, **kwargs: Any) -> Any:
        path = urlparse(request.url).path
        if path == "/.well-known/openid-configuration":
            body: Any = {
                "issuer": ISSUER,
                "authorization_endpoint": f"{ISSUER}/authorize",
                "token_endpoint": f"{ISSUER}/token",
                "jwks_uri": f"{ISSUER}/jwks",
            }
        elif path == "/jwks":
            body = {"keys": [self.key.as_dict(private=False)]}
        else:
            form = parse_qs(str(request.body))
            digest = hashlib.sha256(form["code_verifier"][0].encode()).digest()
            if base64.urlsafe_b64encode(digest).rstrip(b"=").decode() != self.challenge:
                return self.reply(request, 400, {"error": "invalid_grant"})
            body = {"access_token": "a", "token_type": "Bearer", "id_token": self.id_token()}
        return self.reply(request, 200, body)

    def reply(self, request: requests.PreparedRequest, status: int, body: Any) -> Any:
        response = requests.Response()
        response.status_code = status
        response._content = json.dumps(body).encode()
        response.headers["Content-Type"] = "application/json"
        response.request = request
        response.url = str(request.url)
        return response

    def close(self) -> None:
        pass


def setup() -> tuple[TestClient, FakeIssuer]:
    fake = FakeIssuer()
    settings = OidcSettings(ISSUER, "frameout", "secret", "https://studio.test/cb", only=True)
    app = create_app("sqlite://", "internal", oidc=Oidc(settings, adapter=fake))
    return TestClient(app), fake


def start(api: TestClient, fake: FakeIssuer, **claims: Any) -> str:
    started = api.post("/oidc/start", headers=INTERNAL).json()
    query = parse_qs(urlparse(started["url"]).query)
    fake.challenge = query["code_challenge"][0]
    fake.claims = {"nonce": query["nonce"][0], **claims}
    assert query["state"] == [started["state"]]
    return str(started["state"])


def test_valid_callback_signs_in_and_links_the_identity_once() -> None:
    api, fake = setup()
    assert api.get("/oidc/config", headers=INTERNAL).json()["enabled"] is True
    # Sign-up with a password is off when the enterprise sign-in is the only one.
    made = api.post("/accounts", json={"email": "a@b.co", "password": "12345678"}, headers=INTERNAL)
    assert made.status_code == 403

    who = {"sub": "u-1", "email": "Ann@Corp.test", "email_verified": True}
    for _ in range(2):
        state = start(api, fake, **who)
        signed = api.post("/oidc/callback", json={"state": state, "code": "c"}, headers=INTERNAL)
        assert signed.status_code == 200
        me = {**INTERNAL, "Authorization": f"Bearer {signed.json()['token']}"}
        assert api.get("/me", headers=me).json()["email"] == "ann@corp.test"
        assert signed.json()["account"]["id"] == 1
    # The user has no password: signing in with one never works.
    password = {"email": "ann@corp.test", "password": "x" * 8}
    assert api.post("/sessions", json=password, headers=INTERNAL).status_code == 401
    # A state is used once.
    again = api.post("/oidc/callback", json={"state": state, "code": "c"}, headers=INTERNAL)
    assert again.status_code == 400


def test_closed_password_registration_still_admits_new_company_users(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRAMEOUT_DISABLE_REGISTRATION", "1")
    fake = FakeIssuer()
    settings = OidcSettings(ISSUER, "frameout", "secret", "https://studio.test/cb")
    app = create_app("sqlite://", "internal", oidc=Oidc(settings, adapter=fake))
    with TestClient(app, headers=INTERNAL) as api:
        config = api.get("/oidc/config").json()
        assert config["enabled"] and config["only"] and not config["password_disabled"]
        state = start(api, fake, sub="new", email="new@corp.test", email_verified=True)
        signed = api.post("/oidc/callback", json={"state": state, "code": "c"})
        assert signed.status_code == 200
        assert signed.json()["account"]["email"] == "new@corp.test"


def test_bad_state_or_token_is_refused() -> None:
    api, fake = setup()
    start(api, fake, sub="u-1", email="a@corp.test", email_verified=True)
    bad = api.post("/oidc/callback", json={"state": "made-up", "code": "c"}, headers=INTERNAL)
    assert bad.status_code == 400

    # Signed by a key the issuer never published.
    fake.signer = RSAKey.generate_key(2048, parameters={"kid": "k1"})
    state = start(api, fake, sub="u-1", email="a@corp.test", email_verified=True)
    forged = api.post("/oidc/callback", json={"state": state, "code": "c"}, headers=INTERNAL)
    assert forged.status_code == 401

    # The right key, but a nonce from another sign-in.
    fake.signer = fake.key
    state = start(api, fake, sub="u-1", email="a@corp.test")
    fake.claims["nonce"] = "other"
    replayed = api.post("/oidc/callback", json={"state": state, "code": "c"}, headers=INTERNAL)
    assert replayed.status_code == 401
