"""No real payments: tests credit a local personal ledger, then use the production hold routes."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.store import Store, StoreError
from frameout_api.teams import Teams
from frameout_api.wallet import TeamBilling, Wallet

INTERNAL = {"X-Internal-Token": "internal"}


def signed(api: TestClient, email: str) -> tuple[int, dict[str, str]]:
    result = api.post(
        "/accounts", headers=INTERNAL, json={"email": email, "password": "password"}
    ).json()
    return result["account"]["id"], {**INTERNAL, "Authorization": "Bearer " + result["token"]}


def test_wallet(tmp_path: Path) -> None:
    database = f"sqlite:///{tmp_path}/wallet.db"
    app = create_app(database, "internal", tmp_path)
    api = TestClient(app)
    _, owner = signed(api, "owner@x.co")
    uid, ann = signed(api, "ann@x.co")
    _, outsider = signed(api, "other@x.co")
    app.state.store.top_up("owner@x.co", 1000, "local")
    team = api.post("/teams", headers=owner, json={"name": "团队"}).json()["id"]
    path = f"/teams/{team}"
    wallet = path + "/wallet"
    assert api.post(path + "/invites", headers=owner, json={"email": "ann@x.co"}).is_success
    assert api.get(wallet, headers=outsider).status_code == 404
    amount = {"amount_fen": 800, "request_id": "idempotent-1"}
    transfers = wallet + "/transfers"
    limits = wallet + f"/members/{uid}"
    budget = {"limit_fen": 200}
    assert api.post(transfers, headers=ann, json=amount).status_code == 403
    assert api.patch(limits, headers=ann, json=budget).status_code == 403
    for _ in range(2):
        assert api.post(transfers, headers=owner, json=amount).json()["balance_fen"] == 800
    assert api.get("/me", headers=owner).json()["balance_fen"] == 200
    assert api.post(transfers, headers=owner, json={**amount, "amount_fen": 30}).status_code == 409
    assert (
        api.post(
            transfers, headers=owner, json={**amount, "request_id": "idempotent-2"}
        ).status_code
        == 402
    )
    bill = {"team_id": team, "project_id": "p1", "project_title": "第一集", "user_id": uid}
    charge = {"amount_fen": 150, "detail": "生成视频", "team_billing": bill}
    assert api.post("/holds", headers=ann, json=charge).status_code == 422
    assert api.post("/holds/team", headers=ann, json={"amount_fen": 100}).status_code == 422
    assert api.post("/holds/team", headers=ann, json=charge).json()["error"]["code"] == "TEAM_LIMIT"
    assert api.patch(limits, headers=owner, json=budget).status_code == 200
    held = api.post("/holds/team", headers=ann, json=charge).json()
    assert held["balance_fen"] == 650
    assert api.get("/me", headers=ann).json()["balance_fen"] == 0
    assert api.post("/holds/team", headers=ann, json=charge).status_code == 402
    assert api.get(wallet, headers=ann).json()["members"][0]["held_fen"] == 150
    assert api.post(
        f"/holds/{held['hold_id']}/task", headers=INTERNAL, json={"task": "video/1"}
    ).is_success
    api = TestClient(create_app(database, "internal", tmp_path))
    for expected in (True, False):
        assert (
            api.post("/tasks/finish?task=video/1", headers=INTERNAL, json={"ok": True}).json()[
                "closed"
            ]
            is expected
        )
    assert api.get("/me/entries", headers=ann).json() == []
    second = {
        **charge,
        "amount_fen": 50,
        "team_billing": {**bill, "project_id": "p2", "project_title": "第二集"},
    }
    pending = api.post("/holds/team", headers=ann, json=second).json()["hold_id"]
    assert api.post(f"/holds/{pending}/void", headers=INTERNAL).is_success
    pending = api.post("/holds/team", headers=ann, json=second).json()["hold_id"]
    assert (
        api.post(f"/holds/{pending}/settle", headers=INTERNAL, json={"amount_fen": 30}).json()[
            "balance_fen"
        ]
        == 620
    )
    assert api.post(f"/holds/{pending}/settle", headers=INTERNAL, json={}).status_code == 409
    statement = api.get(wallet, headers=owner).json()
    assert statement["balance_fen"] == 620
    assert [(row["project_title"], row["spent_fen"]) for row in statement["projects"]] == [
        ("第二集", 30),
        ("第一集", 150),
    ]
    mine = api.get(wallet, headers=ann).json()
    assert mine["members"] == [
        {
            "user_id": uid,
            "email": "ann@x.co",
            "limit_fen": 200,
            "spent_fen": 180,
            "held_fen": 0,
            "membership_id": next(
                m["membership_id"] for m in statement["members"] if m["user_id"] == uid
            ),
        }
    ]
    assert all(row["email"] == "ann@x.co" for row in mine["entries"])
    assert api.post("/holds/team", headers=owner, json=charge).status_code == 403
    pat = api.post("/me/tokens", headers=owner, json={"name": "script"}).json()["token"]
    personal = {**INTERNAL, "Authorization": "Bearer " + pat}
    assert api.get(wallet, headers=personal).status_code == 403
    assert api.post(transfers, headers=personal, json=amount).status_code == 403
    assert api.patch(limits, headers=personal, json=budget).status_code == 403
    assert api.post("/holds/team", headers=personal, json=charge).status_code == 403
    assert api.delete(path + f"/members/{uid}", headers=owner).is_success
    assert api.post("/holds/team", headers=ann, json=charge).status_code == 404
    assert api.post(path + "/invites", headers=owner, json={"email": "ann@x.co"}).is_success
    assert api.post("/holds/team", headers=ann, json={**charge, "amount_fen": 1}).status_code == 402
    assert len(api.get(wallet, headers=owner).json()["projects"]) == 2


def test_concurrent_balance_and_member_cap(tmp_path: Path) -> None:
    store = Store(f"sqlite:///{tmp_path}/parallel.db")
    teams, wallet = Teams(store.session), Wallet(store)
    owner, _ = store.register("owner@x.co", "password")
    ann, _ = store.register("ann@x.co", "password")
    team = teams.create(owner.id, "test")
    teams.invite(team, owner.id, ann.email)
    store.top_up(owner.email, 100, "sample")

    def transfer(i: int) -> str:
        try:
            wallet.transfer(team, owner.id, 100, str(i))
        except StoreError as error:
            return error.code
        return "ok"

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(transfer, [1, 2])) == ["LOW_BALANCE", "ok"]
    assert store.balance(owner.id) == 0
    wallet.allow(team, owner.id, ann.id, 60)
    billing = TeamBilling(team_id=team, project_id="p", project_title="P", user_id=ann.id)

    def reserve(_: int) -> str:
        try:
            wallet.reserve(ann.id, billing, 40, "image")
        except StoreError as error:
            return error.code
        return "ok"

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(reserve, [1, 2])) == ["TEAM_LIMIT", "ok"]
    assert wallet.statement(team, ann.id).balance_fen == 60
