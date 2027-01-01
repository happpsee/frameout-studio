"""The MP4 policy is separate from the multipart envelope, pictures and existing links."""

from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from test_shares import FILM, INTERNAL, JPEG, register

from frameout_api.main import create_app

FLAG = "FRAMEOUT_FILM_SHARE_MAX_MIB"
MIB = 1024 * 1024


@pytest.mark.parametrize("value", ["0", "-1", "+1", "1.5", "1e2", "251", "５", "private-value"])
def test_invalid_movie_limit_even_when_disabled(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.delenv("FRAMEOUT_S3_BUCKET", raising=False)
    monkeypatch.setenv("FRAMEOUT_DISABLE_FILM_SHARING", "1")
    monkeypatch.setenv(FLAG, value)
    with pytest.raises(ValueError, match=FLAG) as error:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(error.value)


def test_movie_size_survives_policy_changes_without_altering_picture_or_form_limits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = Mock(enabled=True)
    storage.storage_id.return_value = "local"
    monkeypatch.delenv("FRAMEOUT_S3_BUCKET", raising=False)
    monkeypatch.setattr("frameout_api.main.VideoStore", lambda prefix: storage)
    monkeypatch.setenv("FRAMEOUT_PUBLIC_URL", "https://studio.test")
    monkeypatch.setenv("FRAMEOUT_FILM_SHARE_MAX_DAYS", "7")
    monkeypatch.setenv(FLAG, "")
    db = f"sqlite:///{tmp_path / 'shares.db'}"

    def post(api: TestClient, size: int, still: int = 0) -> Response:
        files = {"film": ("movie.mp4", FILM.ljust(size, b"0"), "video/mp4")}
        if still:
            files["board"] = ("still.jpg", JPEG.ljust(still, b"0"), "image/jpeg")
        return api.post("/shares", headers=owner, data={"title": "Screening"}, files=files)

    with TestClient(create_app(db, "internal", tmp_path)) as api:
        owner = register(api, "artist@studio.test")
        assert api.get("/shares/policy", headers=owner).json()["max_film_bytes"] == 250 * MIB
        old = post(api, MIB + 1).json()
        storage.put.assert_called_once()
    storage.reset_mock()
    monkeypatch.setenv(FLAG, " 001 ")
    with TestClient(create_app(db, "internal", tmp_path)) as api:
        assert api.get("/shares/policy", headers=owner).json() == {
            "enabled": True,
            "max_days": 7,
            "max_film_bytes": MIB,
        }
        existing = api.head("/s/" + old["id"] + "/0", headers=INTERNAL)
        assert existing.status_code == 200 and existing.headers["content-length"] == str(MIB + 1)
        for reply, limit in (
            (post(api, MIB + 1), "1 MiB"),
            (post(api, 128, 2 * MIB + 1), "2 MiB"),
            (
                api.post("/shares", headers={**owner, "content-length": str(300 * MIB + 1)}),
                "300 MiB",
            ),
        ):
            assert reply.status_code == 413
            assert reply.json()["error"]["code"] == "SHARE_TOO_LARGE"
            assert limit in reply.json()["error"]["message"]
        storage.put.assert_not_called()
        assert api.get("/shares", headers=owner).json()["shares"] == [old]
        assert post(api, MIB, 2 * MIB).status_code == 201
        assert storage.put.call_count == 2
