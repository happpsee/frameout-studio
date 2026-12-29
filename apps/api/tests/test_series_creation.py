from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.team_assignments import Series
from frameout_api.team_series import SeriesLibrary, SeriesOut

INTERNAL = {"X-Internal-Token": "internal"}


def test_creation_receipt_identifies_the_write_and_preserves_legacy_lists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app("sqlite://", "internal", media_dir=tmp_path)
    api = TestClient(app)
    _, token = app.state.store.register("owner@example.test", "testing")
    auth = {**INTERNAL, "Authorization": "Bearer " + token}
    team = api.post("/teams", headers=auth, json={"name": "临海组"}).json()
    path = "/teams/" + team["id"] + "/series"
    title = {"title": "同名剧"}
    first = api.post(path, headers=auth, json=title)
    assert first.status_code == 201 and isinstance(first.json(), list)
    known = first.json()[0]["id"]
    # A second writer creates the same title between our commit and the listing read.
    listing = SeriesLibrary.listing
    others: list[str] = []

    def interleave(service: SeriesLibrary, tid: str, uid: int) -> list[SeriesOut]:
        if not others:
            with service.session.begin() as db:
                db.add(Series(id="0000000000000000", team_id=tid, title=title["title"]))
            others.append("0000000000000000")
        return listing(service, tid, uid)

    monkeypatch.setattr(SeriesLibrary, "listing", interleave)
    result = api.post(path, headers=auth, json={**title, "include_created": True})
    assert result.status_code == 201
    data = result.json()
    assert data["created_id"] not in [known, *others]
    assert {s["id"] for s in data["series"]} == {known, *others, data["created_id"]}
    assert api.get(path, headers=auth).json() == data["series"]
    changed = api.patch(
        path + "/" + data["created_id"], headers=auth, json={"title": "我的新剧", "revision": 1}
    )
    assert changed.status_code == 200 and isinstance(changed.json(), list)
    assert [s["id"] for s in changed.json() if s["title"] == "我的新剧"] == [data["created_id"]]


def test_permissions_and_revision_are_one_snapshot(tmp_path: Path) -> None:
    """A stale grant must never be returned beside a revision that revoked it."""
    from sqlalchemy import event

    from frameout_api.store import Store
    from frameout_api.team_series import Grant, SeriesIn
    from frameout_api.teams import Teams

    store = Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")
    owner, _ = store.register("screen@example.test", "testing")
    artist, _ = store.register("actor@example.test", "testing")
    teams = Teams(store.session)
    team = teams.create(owner.id, "Studio")
    teams.invite(team, owner.id, artist.email)
    shows = SeriesLibrary(store.session)
    sid = shows.save(
        team, owner.id, SeriesIn(title="Sea", grants=[Grant(user_id=artist.id, edit=True)])
    )
    second = Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")
    other = SeriesLibrary(second.session)
    queries: list[str] = []

    def revoke(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if statement.startswith("SELECT ") and "team_series" in statement:
            queries.append(statement)
            if "team_series.revision" in statement:
                other.save(team, owner.id, SeriesIn(title="Sea", revision=1), sid)

    event.listen(store.engine, "before_cursor_execute", revoke)
    try:
        [row] = shows.listing(team, owner.id)
    finally:
        event.remove(store.engine, "before_cursor_execute", revoke)
    assert row.revision == 2 and row.grants == []
    assert len(queries) == 1
    assert shows.listing(team, artist.id) == []
    shows.save(team, owner.id, SeriesIn(title="Zero grants"))
    assert [x.title for x in shows.listing(team, owner.id)] == ["Sea", "Zero grants"]
