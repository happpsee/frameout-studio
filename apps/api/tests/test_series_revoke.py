"""Team departures revoke the current assignments, not historical submissions or notes."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import pytest
from sqlalchemy import delete, event

from frameout_api.store import Store, StoreError
from frameout_api.team_episodes import Assign, EpisodeIn, Episodes, Review, Take
from frameout_api.team_notices import Notices
from frameout_api.team_series import Grant, SeriesIn, SeriesLibrary
from frameout_api.teams import Member, Teams


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    return Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")


def crew(store: Store) -> tuple[str, int, int]:
    owner, _ = store.register("owner@example.test", "local-test")
    member, _ = store.register("artist@example.test", "local-test")
    teams = Teams(store.session)
    team = teams.create(owner.id, "First studio")
    teams.invite(team, owner.id, member.email)
    return team, owner.id, member.id


def version(episode: str, artist: int, number: int, tag: int) -> Take:
    return Take(
        id=f"{tag:032x}",
        episode_id=episode,
        author_id=artist,
        number=number,
        duration_ms=900,
        kind="video/mp4",
    )


@pytest.mark.parametrize("leaving", [True, False])
def test_legacy_editor_and_shots_need_new_assignments_after_rejoining(
    store: Store, leaving: bool
) -> None:
    team, owner, artist = crew(store)
    teams = Teams(store.session)
    cuts = Episodes(store.session)
    other = teams.create(owner, "Other studio")
    teams.invite(other, owner, "artist@example.test")
    body = EpisodeIn(title="Pilot", editor_id=artist)
    episode = cuts.save(team, owner, body)
    unrelated = cuts.save(other, owner, body)
    group = Assign(first=1, last=4, assignee_id=artist)
    cuts.assign(team, artist, episode, group)
    cuts.assign(other, artist, unrelated, group)
    for n in [2, 3, 4]:
        take = version(episode, artist, n, n)
        cuts.deliver(team, artist, episode, n, 1, take)
        if n != 2:
            decision = Review(
                take_id=take.id,
                revision=2,
                at_ms=250,
                decision="approved" if n == 3 else "redo",
                message="Timing",
            )
            cuts.review(team, owner, episode, decision)
    before = cuts.read(team, owner, episode)
    cuts.deliver(team, artist, episode, 1, 1)  # checks before uploading without committing
    teams.remove(team, artist if leaving else owner, artist)
    removed = cuts.read(team, owner, episode)
    assert removed.editor_id is None
    assert cuts.list(team, owner)[0].editor_id is None
    assert all(shot.assignee_id is None for shot in removed.shots)
    teams.invite(team, owner, "artist@example.test")
    current = cuts.read(team, artist, episode)
    assert not current.can_direct and current.editor_id is None
    assert current.shots == removed.shots
    for old, now in zip(before.shots, current.shots, strict=True):
        assert now.status == old.status and now.takes == old.takes
        assert now.revision == old.revision + 1
    assert cuts.read(other, artist, unrelated).can_direct
    cuts.deliver(other, artist, unrelated, 1, 1)
    with pytest.raises(StoreError) as denied:
        cuts.assign(team, artist, episode, group)
    assert denied.value.code == "DIRECT_ONLY"
    with pytest.raises(StoreError) as unassigned:
        cuts.deliver(team, artist, episode, 4, current.shots[3].revision)
    assert unassigned.value.code == "NOT_ASSIGNED"

    # Reviewing historical work should not notify the former assignee that they must resubmit.
    shot = current.shots[1]
    redo = Review(take_id=shot.takes[0].id, revision=shot.revision, at_ms=100, decision="redo")
    cuts.review(team, owner, episode, redo)
    assert Notices(store.session).inbox(team, artist).unread == 0
    with pytest.raises(StoreError) as approved:
        cuts.assign(team, owner, episode, group)
    assert approved.value.code == "ALREADY_ASSIGNED"
    assert cuts.read(team, owner, episode).shots[0].assignee_id is None
    cuts.assign(team, owner, episode, Assign(first=1, last=2, assignee_id=artist))
    renewed = cuts.read(team, artist, episode)
    assert renewed.shots[0].revision > current.shots[0].revision
    with pytest.raises(StoreError) as stale:
        cuts.deliver(team, artist, episode, 1, 1, version(episode, artist, 1, 70))
    assert stale.value.code == "SHOT_CHANGED"
    cuts.deliver(
        team, artist, episode, 2, renewed.shots[1].revision, version(episode, artist, 2, 71)
    )
    takes = cuts.read(team, owner, episode).shots[1].takes
    assert [take.version for take in takes] == [2, 1]
    assert takes[1].author_id == artist and takes[1].notes[0].decision == "redo"
    cuts.save(team, owner, body, episode)
    assert cuts.read(team, artist, episode).can_direct


def test_fresh_series_access_does_not_reactivate_an_old_assignment(store: Store) -> None:
    team, owner, artist = crew(store)
    teams = Teams(store.session)
    shows = SeriesLibrary(store.session)
    cuts = Episodes(store.session)
    access = SeriesIn(title="Series", grants=[Grant(user_id=artist, deliver=True)])
    shows.save(team, owner, access)
    show = shows.listing(team, owner)[0]
    episode = cuts.save(team, owner, EpisodeIn(title="Episode", series_id=show.id))
    cuts.assign(team, owner, episode, Assign(first=1, last=1, assignee_id=artist))
    teams.remove(team, owner, artist)
    teams.invite(team, owner, "artist@example.test")
    assert not shows.listing(team, artist)
    access.revision = shows.listing(team, owner)[0].revision
    shows.save(team, owner, access, show.id)
    cut = cuts.read(team, artist, episode)
    assert artist in cut.deliverers and cut.shots[0].assignee_id is None
    with pytest.raises(StoreError) as error:
        cuts.deliver(team, artist, episode, 1, cut.shots[0].revision)
    assert error.value.code == "NOT_ASSIGNED"


def test_upgrade_preserves_live_work_and_revokes_previously_departed_members(
    store: Store, tmp_path: Path
) -> None:
    team, owner, artist = crew(store)
    cuts = Episodes(store.session)
    episode = cuts.save(team, owner, EpisodeIn(title="Pilot", editor_id=artist))
    cuts.assign(team, owner, episode, Assign(first=1, last=1, assignee_id=artist))
    cuts.assign(team, owner, episode, Assign(first=2, last=2, assignee_id=owner))
    cuts.deliver(team, artist, episode, 1, 1, version(episode, artist, 1, 1))
    # Previously deployed services left the editor and assignee columns unchanged on departure.
    with store.session.begin() as db:
        db.execute(delete(Member).where(Member.team_id == team, Member.user_id == artist))
    store.engine.dispose()
    file = tmp_path / "studio.sqlite"
    with sqlite3.connect(file) as conn:
        if "assignment_active" in [row[1] for row in conn.execute("pragma table_info(team_shots)")]:
            conn.execute("ALTER TABLE team_shots DROP COLUMN assignment_active")
    upgraded = Store(f"sqlite:///{file}")
    Teams(upgraded.session).invite(team, owner, "artist@example.test")
    result = Episodes(upgraded.session).read(team, artist, episode)
    assert not result.can_direct and result.editor_id is None
    assert result.shots[0].assignee_id is None
    assert result.shots[0].takes[0].author_id == artist
    assert result.shots[1].assignee_id == owner and result.shots[1].revision == 1


def test_concurrent_grant_cannot_outlive_removal(store: Store, tmp_path: Path) -> None:
    team, owner, artist = crew(store)
    worker = Store(f"sqlite:///{tmp_path / 'studio.sqlite'}")
    changed = Event()
    resume = Event()
    started = Event()
    sql: list[str] = []

    def hold_removal(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if statement.startswith("DELETE FROM team_members"):
            changed.set()
            assert resume.wait(timeout=5)

    def watch_grant(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        sql.append(statement)
        started.set()

    owner_api = Teams(store.session)
    seats = SeriesLibrary(worker.session)
    event.listen(store.engine, "after_cursor_execute", hold_removal)
    event.listen(worker.engine, "before_cursor_execute", watch_grant)
    grant = SeriesIn(title="Series", grants=[Grant(user_id=artist, edit=True)])
    with ThreadPoolExecutor(max_workers=2) as workers:
        removal = workers.submit(owner_api.remove, team, owner, artist)
        try:
            assert changed.wait(timeout=5)
            update = workers.submit(seats.save, team, owner, grant)
            assert started.wait(timeout=5)
        finally:
            resume.set()
        removal.result(timeout=5)
        assert sql[0].startswith("UPDATE teams ")
        with pytest.raises(StoreError) as error:
            update.result(timeout=5)
        assert error.value.code == "INVALID_GRANT"
    owner_api.invite(team, owner, "artist@example.test")
    assert not seats.listing(team, artist)


def test_only_mutations_take_the_team_lock_before_membership_checks(store: Store) -> None:
    team, owner, artist = crew(store)
    cuts = Episodes(store.session)
    sql: list[str] = []

    def capture(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        sql.append(statement)

    def assert_locked() -> None:
        assert sql[0].startswith("UPDATE teams ")
        sql.clear()

    event.listen(store.engine, "before_cursor_execute", capture)
    Teams(store.session).set_can_publish(team, owner, artist, True)
    assert_locked()
    episode = cuts.save(team, owner, EpisodeIn(title="Pilot", editor_id=artist))
    assert_locked()
    cuts.assign(team, artist, episode, Assign(first=1, last=1, assignee_id=artist))
    assert_locked()
    cuts.deliver(team, artist, episode, 1, 1)
    cuts.read(team, artist, episode)
    cuts.list(team, artist)
    SeriesLibrary(store.session).listing(team, artist)
    assert not any(statement.startswith("UPDATE teams ") for statement in sql)
    sql.clear()
    take = version(episode, artist, 1, 55)
    cuts.deliver(team, artist, episode, 1, 1, take)
    assert_locked()
    cuts.review(team, owner, episode, Review(take_id=take.id, at_ms=0, revision=2, message="OK"))
    assert_locked()


def test_legacy_grant_written_after_removal_is_not_restored_on_rejoin(store: Store) -> None:
    team, owner, artist = crew(store)
    shows = SeriesLibrary(store.session)
    shows.save(team, owner, SeriesIn(title="Old", grants=[Grant(user_id=artist, edit=True)]))
    previous = shows.listing(team, owner)[0]
    # Simulate a grant that raced past removal in an old worker.
    with store.session.begin() as db:
        db.execute(delete(Member).where(Member.team_id == team, Member.user_id == artist))
    Teams(store.session).invite(team, owner, "artist@example.test")
    assert not shows.listing(team, artist)
    assert shows.listing(team, owner)[0].revision != previous.revision
