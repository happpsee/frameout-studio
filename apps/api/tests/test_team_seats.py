"""One seat per person or active reservation, including registration and concurrent requests."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from test_invite_mail import ACCEPT, account, config

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.store import Store, StoreError
from frameout_api.teams import Invite, InviteLink, Teams

LIMIT = "FRAMEOUT_TEAM_MEMBER_LIMIT"


def test_validate_limit_at_startup(monkeypatch: pytest.MonkeyPatch) -> None:
    store = Store("sqlite://")
    for value in ("0", "51", "-1", "1.5", "+2", "５", "1e1", "private-value"):
        monkeypatch.setenv(LIMIT, value)
        with pytest.raises(ValueError, match=LIMIT) as exc:
            Teams(store.session)
        assert "private-value" not in str(exc.value)
    for value, expected in ((" ", 50), (" 001 ", 1), ("50", 50)):
        monkeypatch.setenv(LIMIT, value)
        assert Teams(store.session).member_limit == expected


def test_pending_registration_reserves_the_last_seat(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(LIMIT, "2")
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    account(api, "other@example.test")
    team = api.post("/teams", json={"name": "Studio"}, headers=owner).json()
    path = f"/teams/{team['id']}"
    for email in ("GUEST@example.test", "guest@example.test"):
        response = api.post(path + "/invites", headers=owner, json={"email": email})
        assert response.status_code == 200
        assert len(response.json()["invites"]) == 1
    for email in ("different@example.test", "other@example.test"):
        response = api.post(path + "/invites", headers=owner, json={"email": email})
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "TEAM_FULL"
    current = api.get(path, headers=owner).json()
    assert current["reserved"] == 1 and current["member_limit"] == 2
    guest = account(api, "guest@example.test")
    current = api.get(path, headers=owner).json()
    assert current["reserved"] == 0 and len(current["members"]) == 2
    assert len(api.get("/teams", headers=guest).json()["teams"]) == 1


def test_historical_invites_cannot_overfill_or_break_registration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Store("sqlite://")
    alice, _ = store.register("alice@example.test", "test-pass")
    teams = Teams(store.session)
    full = teams.create(alice.id, "Full")
    available = teams.create(alice.id, "Available")
    teams.invite(full, alice.id, "a@example.test")
    teams.invite(full, alice.id, "b@example.test")
    teams.invite(available, alice.id, "b@example.test")
    monkeypatch.setenv(LIMIT, "2")
    teams = Teams(store.session)
    a, _ = store.register("a@example.test", "test-pass")
    b, _ = store.register("b@example.test", "test-pass")
    teams.join_invited(a)
    teams.join_invited(b)
    assert [team.id for team, _ in teams.mine(b.id)] == [available]
    assert len(teams.view(full, alice.id).members) == 2
    teams.remove(full, alice.id, a.id)
    teams.invite(full, alice.id, b.email)
    assert len(teams.view(full, alice.id).members) == 2
    assert teams.view(full, alice.id).invites == []


def test_mail_expiry_and_cancellation_release_slots(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    monkeypatch.setenv(LIMIT, "2")
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    app = create_app("sqlite://", "internal")
    api = TestClient(app)
    owner = account(api, "owner@example.test")
    guest = account(api, "a@example.test")
    team = api.post("/teams", json={"name": "Studio"}, headers=owner).json()
    path = f"/teams/{team['id']}/invites"
    a = {"email": "a@example.test"}
    b = {"email": "b@example.test"}
    api.post(path, headers=owner, json=a)
    assert api.post(path, headers=owner, json=b).status_code == 409
    with app.state.store.session.begin() as db:
        link = db.scalar(select(InviteLink))
        assert link
        link.created_at = datetime.now(UTC) - timedelta(days=8)
    pending = api.post(path, headers=owner, json=b).json()
    assert pending["reserved"] == 1 and len(pending["invites"]) == 2
    assert api.post(path, headers=owner, json=a).status_code == 409
    assert len(sent) == 2
    api.delete(f"{path}/{pending['invites'][1]['id']}", headers=owner)
    assert api.post(path, headers=owner, json=a).status_code == 200
    assert api.post(ACCEPT, headers=guest, json={"token": sent[-1]}).status_code == 200
    assert api.post(path, headers=owner, json=b).status_code == 409


def test_racing_workers_cannot_both_reserve_the_last_seat(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv(LIMIT, "2")
    url = f"sqlite:///{tmp_path / 'team.db'}"
    stores = [Store(url), Store(url)]
    owner, _ = stores[0].register("o@example.test", "test-pass")
    workers = [Teams(store.session) for store in stores]
    tid = workers[0].create(owner.id, "shared")
    barrier = Barrier(2)

    def reserve(index: int) -> str:
        barrier.wait(timeout=5)
        try:
            workers[index].invite(tid, owner.id, f"person{index}@example.test")
            return "ok"
        except StoreError as exc:
            return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(reserve, range(2))) == ["TEAM_FULL", "ok"]
    assert len(workers[0].view(tid, owner.id).invites) == 1


def test_duplicate_local_invites_never_bypass_email_confirmation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Store("sqlite://")
    owner, _ = store.register("owner@example.test", "test-pass")
    tid = Teams(store.session).create(owner.id, "Studio")
    email = "guest@example.test"

    def legacy_duplicate() -> None:
        with store.session.begin() as db:
            db.add(Invite(team_id=tid, email=email, invited_by=owner.id))

    legacy_duplicate()
    legacy_duplicate()
    config(monkeypatch)
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    service = Teams(store.session)
    service.invite(tid, owner.id, email)
    legacy_duplicate()  # A mixed set of rows from an older version.
    guest, _ = store.register(email, "test-pass")
    service.join_invited(guest)
    assert service.mine(guest.id) == []
    detail = service.view(tid, owner.id)
    assert len(detail.invites) == detail.reserved == 1
    assert detail.invites[0].expires_at
    monkeypatch.setenv("FRAMEOUT_SMTP_HOST", "")
    with pytest.raises(StoreError, match="邮件邀请"):
        Teams(store.session).invite(tid, owner.id, email)
    assert service.accept(guest, sent[0]) == tid
    assert service.view(tid, owner.id).invites == []


def test_local_invitation_rechecks_registration_at_commit(tmp_path: Path) -> None:
    # Model a second worker that saw no pending invites but committed its new user
    # after the inviting worker's initial lookup. SQLite itself serializes writers.
    url = f"sqlite:///{tmp_path / 'registration.db'}"
    first, second = Store(url), Store(url)
    owner, _ = first.register("owner@example.test", "test-pass")
    service = Teams(first.session)
    tid = service.create(owner.id, "Studio")
    email = "guest@example.test"
    event.listen(
        first.session, "after_commit", lambda db: second.register(email, "test-pass"), once=True
    )
    service.invite(tid, owner.id, email)
    detail = service.view(tid, owner.id)
    assert len(detail.members) == 2 and detail.reserved == 0


def test_lower_limit_keeps_members_and_unconsumed_mail_link(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config(monkeypatch)
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    store = Store("sqlite://")
    owner, _ = store.register("owner@example.test", "test-pass")
    guest, _ = store.register("guest@example.test", "test-pass")
    original = Teams(store.session)
    tid = original.create(owner.id, "Studio")
    original.invite(tid, owner.id, guest.email)
    monkeypatch.setenv(LIMIT, "1")
    reduced = Teams(store.session)
    with pytest.raises(StoreError) as blocked:
        reduced.accept(guest, sent[0])
    assert blocked.value.code == "TEAM_FULL"
    assert reduced.view(tid, owner.id).reserved == 1
    assert original.accept(guest, sent[0]) == tid
    assert len(reduced.view(tid, owner.id).members) == 2
    assert reduced.view(tid, guest.id).reserved is None
