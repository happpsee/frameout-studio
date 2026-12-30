"""Domain rules apply when inviting AND joining. Existing members keep their access."""

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from test_invite_mail import ACCEPT, INTERNAL, account, config
from test_oidc import ISSUER, FakeIssuer, start

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings

FLAG = "FRAMEOUT_TEAM_INVITE_DOMAINS"
PREVIEW = "/teams/invitations/preview"
GUEST = "guest@vendor.test"
DOMAIN = "studio.test"


def blocked(reply: Response) -> None:
    assert reply.status_code == 403
    assert reply.json()["error"]["code"] == "INVITE_DOMAIN_BLOCKED"
    assert DOMAIN not in reply.text and GUEST not in reply.text


def test_domains_checked_at_startup_without_smtp(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    for invalid in (
        "user@studio.test",
        "*.studio.test",
        "studio.test,",
        ",studio.test",
        "studio.test,,dev.test",
        "studio.test ,  ,dev.test",
        "studio",
        "studio..test",
        "studio.test.",
        "vendor..example",
        "127.0.0.1",
        "_mail.test",
        "host.test:443",
        "example.test\n",
        "企业.test",
        "https://private.test",
        "-test.org",
        "team-.example",
        "x" * 64 + ".test",
        "abc." * 63 + "org",
    ):
        monkeypatch.setenv(FLAG, invalid)
        with pytest.raises(ValueError, match=FLAG) as error:
            create_app("sqlite://", "internal")
        assert "private.test" not in str(error.value)


def test_exact_match_case_spaces_and_registered_local_addition(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    monkeypatch.setenv(FLAG, "  STUDIO.test , dept.partner.test, studio.test  ")
    with TestClient(create_app("sqlite://", "internal")) as api:
        owner = account(api, "owner@outside.test")
        guest = account(api, GUEST)
        employee = account(api, "staff@studio.test")
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "海岸"}).json()["id"]
        for email in (
            GUEST,
            "staff@sub.studio.test",
            "staff@notstudio.test",
            "staff@studio.test.other",
            "a@partner.test",
        ):
            blocked(api.post(path + "/invites", headers=owner, json={"email": email}))
        assert api.get("/teams", headers=guest).json()["teams"] == []
        assert api.get(path, headers=owner).json()["reserved"] == 0
        assert (
            api.post(
                path + "/invites", headers=owner, json={"email": "Staff@Studio.Test"}
            ).status_code
            == 200
        )
        assert api.get(path, headers=employee).status_code == 200
        invite = api.post(
            path + "/invites", headers=owner, json={"email": "new@dept.partner.test"}
        ).json()
        assert invite["reserved"] == 1 and invite["invites"][0]["domain_blocked"] is False
        joined = account(api, "new@dept.partner.test")
        assert api.get(path, headers=joined).status_code == 200


def test_policy_change_preserves_members_and_local_invites_without_blocking_signup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = "sqlite:///" + str(tmp_path / "local.db")
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    monkeypatch.setenv("FRAMEOUT_TEAM_MEMBER_LIMIT", "3")
    monkeypatch.setenv(FLAG, "")
    with TestClient(create_app(db, "internal")) as api:
        owner = account(api, "owner@studio.test")
        prior = account(api, "prior@vendor.test")
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "潮汐"}).json()["id"]
        invites = path + "/invites"
        assert (
            api.post(invites, headers=owner, json={"email": "prior@vendor.test"}).status_code == 200
        )
        pending = api.post(invites, headers=owner, json={"email": GUEST}).json()
        assert pending["reserved"] == 1
    monkeypatch.setenv(FLAG, DOMAIN)
    with TestClient(create_app(db, "internal")) as api:
        guest = account(api, GUEST)
        assert api.get("/teams", headers=guest).json()["teams"] == []
        assert api.get(path, headers=prior).status_code == 200
        shown = api.get(path, headers=owner).json()
        assert shown["reserved"] == 0 and shown["invites"][0]["domain_blocked"]
        blocked(api.post(invites, headers=owner, json={"email": GUEST}))
        active = api.post(invites, headers=owner, json={"email": "artist@studio.test"}).json()
        assert active["reserved"] == 1
        new = next(item for item in active["invites"] if not item["domain_blocked"])
        assert api.delete(invites + "/" + str(new["id"]), headers=owner).status_code == 200
    monkeypatch.setenv(FLAG, "  ")
    with TestClient(create_app(db, "internal")) as api:
        assert api.get(path, headers=owner).json()["reserved"] == 1
        assert api.get("/teams", headers=guest).json()["teams"] == []
        assert api.post(invites, headers=owner, json={"email": GUEST}).status_code == 200
        assert api.get(path, headers=guest).status_code == 200


def test_first_company_sign_in_provisions_the_account_but_only_joins_allowed_teams(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = "sqlite:///" + str(tmp_path / "company.db")
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    monkeypatch.delenv(FLAG, raising=False)
    employee = "employee@studio.test"
    with TestClient(create_app(db, "internal")) as api:
        owner = account(api, "owner@studio.test")
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "星光"}).json()["id"]
        for email in (GUEST, employee):
            sent = api.post(path + "/invites", headers=owner, json={"email": email})
            assert sent.status_code == 200
    monkeypatch.setenv(FLAG, DOMAIN)
    issuer = FakeIssuer()
    settings = OidcSettings(ISSUER, "frameout", "secret", "https://studio.test/cb", only=True)
    with TestClient(create_app(db, "internal", oidc=Oidc(settings, adapter=issuer))) as api:
        for email in (GUEST, employee):
            state = start(api, issuer, sub=email, email=email, email_verified=True)
            signed = api.post(
                "/oidc/callback", headers=INTERNAL, json={"state": state, "code": "c"}
            )
            assert signed.status_code == 200
            assert signed.json()["account"]["email"] == email
        shown = api.get(path, headers=owner).json()
        assert {m["email"] for m in shown["members"]} == {"owner@studio.test", employee}
        assert [i["email"] for i in shown["invites"]] == [GUEST]
        assert shown["reserved"] == 0


def test_policy_pauses_original_mail_link_without_rotating_or_sending(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = "sqlite:///" + str(tmp_path / "mail.db")
    config(monkeypatch)
    monkeypatch.delenv(FLAG, raising=False)
    monkeypatch.setenv("FRAMEOUT_TEAM_MEMBER_LIMIT", "3")
    with patch.object(InviteMail, "send") as send, TestClient(create_app(db, "internal")) as api:
        owner = account(api, "owner@studio.test")
        guest = account(api, GUEST)
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "雨夜"}).json()["id"]
        invites = path + "/invites"
        old = api.post(invites, headers=owner, json={"email": GUEST}).json()["invites"][0]
        token = {"token": send.call_args.args[-1]}
        assert api.post(PREVIEW, headers=guest, json=token).status_code == 200
        current = api.post(invites, headers=owner, json={"email": "other@vendor.test"}).json()
        other = next(item for item in current["invites"] if item["email"] != GUEST)
    monkeypatch.setenv(FLAG, DOMAIN)
    with patch.object(InviteMail, "send") as send, TestClient(create_app(db, "internal")) as api:
        blocked(api.post(invites, headers=owner, json={"email": "another@vendor.test"}))
        blocked(
            api.post(invites, headers=owner, json={"email": GUEST, "expected": old["revision"]})
        )
        for route in (PREVIEW, ACCEPT):
            assert (
                api.post(route, headers=owner, json=token).json()["error"]["code"] == "INVITE_EMAIL"
            )
            blocked(api.post(route, headers=guest, json=token))
        send.assert_not_called()
        kept = api.delete(f"{invites}/{other['id']}/{other['revision']}", headers=owner).json()
        assert kept["reserved"] == 0 and kept["invites"] == [{**old, "domain_blocked": True}]
        assert (
            api.post(invites, headers=owner, json={"email": "staff@studio.test"}).status_code == 200
        )
        send.assert_called_once()
    monkeypatch.setenv(FLAG, "vendor.test,studio.test")
    with patch.object(InviteMail, "send") as send, TestClient(create_app(db, "internal")) as api:
        assert api.get(path, headers=owner).json()["reserved"] == 2
        assert (
            api.post(PREVIEW, headers=guest, json=token).json()["expires_at"] == old["expires_at"]
        )
        assert api.post(ACCEPT, headers=guest, json=token).status_code == 200
        send.assert_not_called()
