"""Team upload policy applies to new deliveries without hiding previous takes."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from test_team_episodes import INTERNAL, MP4, register

from frameout_api.main import create_app

SIZE = "FRAMEOUT_TEAM_CLIP_MAX_MIB"
DURATION = "FRAMEOUT_TEAM_CLIP_MAX_SECONDS"
DISABLE = "FRAMEOUT_DISABLE_TEAM_DELIVERY"
MIB = 1 << 20


@pytest.mark.parametrize(
    "key,value",
    [
        (DISABLE, "yes"),
        (DISABLE, "private-value"),
        (SIZE, "0"),
        (SIZE, "101"),
        (SIZE, "1.5"),
        (DURATION, "901"),
        (DURATION, "-1"),
        (DURATION, "２"),
        (DURATION, "private-value"),
    ],
)
def test_invalid_policy_fails_at_startup(
    monkeypatch: pytest.MonkeyPatch, key: str, value: str
) -> None:
    monkeypatch.setenv(key, value)
    with pytest.raises(ValueError, match=key) as error:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(error.value)


def test_policy_is_private_and_checked_before_writing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for key in (SIZE, DURATION, DISABLE, "FRAMEOUT_S3_BUCKET"):
        monkeypatch.delenv(key, raising=False)
    url = f"sqlite:///{tmp_path / 'account.db'}"
    api = TestClient(create_app(url, "internal", tmp_path))
    owner = register(api, "owner")
    other = register(api, "other")
    team = api.post("/teams", headers=owner, json={"name": "月光"}).json()
    base = f"/teams/{team['id']}"
    policy = base + "/delivery-policy"
    assert api.get(policy, headers=INTERNAL).status_code == 401
    assert api.get(policy, headers=other).status_code == 404
    assert api.get(policy, headers=owner).json() == {
        "enabled": True,
        "max_bytes": 100 * MIB,
        "max_duration_ms": 900000,
    }
    ep = api.post(base + "/episodes", headers=owner, json={"title": "序章"}).json()
    path = f"{base}/episodes/{ep['id']}"
    assigned = api.post(
        path + "/assign", headers=owner, json={"first": 1, "last": 2, "assignee_id": ep["me"]}
    ).json()
    monkeypatch.setenv(SIZE, " 001 ")
    monkeypatch.setenv(DURATION, "5")
    monkeypatch.setenv(DISABLE, "0")
    api = TestClient(create_app(url, "internal", tmp_path))
    assert api.get(policy, headers=owner).json() == {
        "enabled": True,
        "max_bytes": MIB,
        "max_duration_ms": 5000,
    }

    def upload(length: int, duration: int, number: int = 1, *, outsider: bool = False) -> Response:
        return api.post(
            path + "/deliver",
            headers=other if outsider else owner,
            data={"number": number, "revision": 1, "duration_ms": duration},
            files={"video": ("local.mp4", MP4.ljust(length, b"0"), "video/mp4")},
        )

    assert upload(MIB + 1, 5000, outsider=True).status_code == 404
    large = upload(MIB + 1, 5000)
    assert large.status_code == 413 and large.json()["error"]["code"] == "CLIP_SIZE"
    long = upload(len(MP4), 5001)
    assert long.status_code == 422 and long.json()["error"]["code"] == "CLIP_DURATION"
    assert api.get(path, headers=owner).json() == assigned
    assert not (tmp_path / "episodes").exists()
    valid = upload(MIB, 5000)
    assert valid.status_code == 201
    take = valid.json()["shots"][0]["takes"][0]
    monkeypatch.setenv(DISABLE, "1")
    api = TestClient(create_app(url, "internal", tmp_path))
    assert not api.get(policy, headers=owner).json()["enabled"]
    rejected = upload(len(MP4), 1000, 2)
    assert rejected.status_code == 403 and rejected.json()["error"]["code"] == "DELIVERY_DISABLED"
    assert api.get(path, headers=owner).json() == valid.json()
    assert len(api.get(f"{base}/clips/{take['id']}/video", headers=owner).content) == MIB
    assert len(list((tmp_path / "episodes" / team["id"]).iterdir())) == 1
    monkeypatch.setenv(DISABLE, "")
    api = TestClient(create_app(url, "internal", tmp_path))
    assert upload(len(MP4), 1000, 2).status_code == 201
