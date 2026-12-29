"""Independent publishers, legacy duplicate version numbers and permission changes."""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from threading import Event

import pytest
from sqlalchemy import event

from frameout_api.store import Store, StoreError
from frameout_api.team_library import AssetVersion, TeamLibrary
from frameout_api.teams import Teams


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    monkeypatch.delenv("FRAMEOUT_S3_BUCKET", raising=False)
    return Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")


def crew(store: Store) -> tuple[str, int, int]:
    owner, _ = store.register("director@example.test", "local-test")
    artist, _ = store.register("artist@example.test", "local-test")
    teams = Teams(store.session)
    team = teams.create(owner.id, "Studio")
    teams.invite(team, owner.id, artist.email)
    teams.set_can_publish(team, owner.id, artist.id, True)
    return team, owner.id, artist.id


def test_two_publishers_choose_distinct_versions(store: Store, tmp_path: Path) -> None:
    team, owner, artist = crew(store)
    worker = Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")
    first = TeamLibrary(store.session, tmp_path)
    second = TeamLibrary(worker.session, tmp_path)
    asset = first.publish(team, owner, None, {"name": "Pilot"}).asset_id
    ready = Event()
    resume = Event()

    def hold_insert(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        if sql.startswith("INSERT INTO team_asset_versions"):
            ready.set()
            assert resume.wait(timeout=10)

    def competing_lock(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        if sql.startswith("UPDATE teams "):
            resume.set()

    # Hold the first writer after it picked a number. Without serialization the second
    # can commit that same number. With the team lock the second must wait its turn.
    event.listen(store.engine, "before_cursor_execute", hold_insert)
    event.listen(worker.engine, "before_cursor_execute", competing_lock)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(first.publish, team, owner, asset, {"name": "A"})
        try:
            assert ready.wait(timeout=10)
            other = second.publish(team, artist, asset, {"name": "B"})
        finally:
            resume.set()
        assert (pending.result(timeout=10).number, other.number) == (2, 3)
    history = first.versions(team, owner, asset)
    assert [item.content["name"] for item in history] == ["B", "A", "Pilot"]
    assert first.latest(team, owner) == [history[0]]


def test_latest_and_history_keep_legacy_ties_in_id_order(store: Store, tmp_path: Path) -> None:
    team, owner, artist = crew(store)
    library = TeamLibrary(store.session, tmp_path)
    asset = library.publish(team, owner, None, {"name": "Original"}).asset_id
    library.publish(team, owner, asset, {"name": "Second"})
    with store.session.begin() as db:
        # A larger id wins only *within* a version number, even if its clock was behind.
        for number, name in [(2, "Second again"), (1, "Original again")]:
            db.add(
                AssetVersion(
                    asset_id=asset,
                    number=number,
                    content=json.dumps({"name": name}),
                    published_by=artist,
                    published_at=datetime(2001, 1, 1, tzinfo=UTC),
                )
            )
    latest = library.latest(team, owner)
    assert [(v.number, v.content["name"]) for v in latest] == [(2, "Second again")]
    assert latest[0].published_by == "artist@example.test"
    history = library.versions(team, artist, asset)
    assert [(v.number, v.content["name"]) for v in history] == [
        (2, "Second again"),
        (2, "Second"),
        (1, "Original again"),
        (1, "Original"),
    ]
    assert library.publish(team, owner, asset, {"name": "New"}).number == 3
    assert library.versions(team, owner, asset)[1:] == history


@pytest.mark.parametrize("media", [True, False])
def test_revoke_just_before_first_write(
    store: Store, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, media: bool
) -> None:
    team, owner, artist = crew(store)
    worker = Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")
    library = TeamLibrary(worker.session, tmp_path)
    asset = library.publish(team, owner, None, {"name": "Original"}).asset_id
    picture = b"fake png"
    digest = hashlib.sha256(picture).hexdigest()
    writes: list[str] = []
    uploaded: list[bytes] = []

    def put(_digest: str, data: bytes, _kind: str) -> None:
        assert not writes  # storage I/O must finish before taking the lock
        uploaded.append(data)

    def revoke(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        if sql.startswith(("UPDATE ", "INSERT ")):
            if not writes:
                Teams(store.session).set_can_publish(team, owner, artist, False)
            writes.append(sql)

    monkeypatch.setattr(library.pictures, "put", put)
    event.listen(worker.engine, "before_cursor_execute", revoke)
    with pytest.raises(StoreError) as denied:
        if media:
            library.put_media(team, artist, digest, picture, "image/png")
        else:
            library.publish(team, artist, asset, {"name": "Outdated"})
    assert denied.value.code == "NO_PUBLISH"
    assert uploaded == ([picture] if media else [])
    assert writes[0].startswith("UPDATE teams ")
    assert [item.number for item in library.versions(team, owner, asset)] == [1]
    with pytest.raises(StoreError) as missing:
        library.media_access(team, owner, digest)
    assert missing.value.code == "NO_MEDIA"


def test_library_reads_do_not_lock_or_query_once_per_result(store: Store, tmp_path: Path) -> None:
    team, owner, artist = crew(store)
    library = TeamLibrary(store.session, tmp_path)
    asset = library.publish(team, owner, None, {"name": "First"}).asset_id
    queries: list[str] = []

    def record(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        queries.append(sql)

    def count_reads() -> int:
        queries.clear()
        library.latest(team, artist)
        library.versions(team, artist, asset)
        assert all(sql.startswith("SELECT ") for sql in queries)
        return len(queries)

    event.listen(store.engine, "before_cursor_execute", record)
    single = count_reads()
    for i in range(4):
        library.publish(team, artist, asset, {"name": f"Revision {i}"})
        library.publish(team, owner, None, {"name": f"Other asset {i}"})
    assert count_reads() == single
