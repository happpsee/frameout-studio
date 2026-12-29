import psycopg
import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app


def test_health() -> None:
    client = TestClient(create_app("sqlite://", "t"))
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_openapi_describes_health() -> None:
    schema = create_app("sqlite://", "t").openapi()
    assert "/health" in schema["paths"]


def test_readiness_needs_internal_auth_and_a_working_account_table() -> None:
    app = create_app("sqlite://", "t")
    client = TestClient(app)
    assert client.get("/ready").status_code == 403
    headers = {"X-Internal-Token": "t"}
    assert client.get("/ready", headers=headers).json() == {"status": "ok"}
    with app.state.store.engine.begin() as db:
        db.exec_driver_sql("DROP TABLE users")
    response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert "users" not in response.text
    assert client.get("/health").status_code == 200


def test_postgres_uses_utc_before_opening_the_first_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class StopConnect(Exception):
        pass

    def inspect_options(*args: object, **kwargs: object) -> None:
        assert kwargs.get("options") == "-c timezone=UTC"
        raise StopConnect

    monkeypatch.setattr(psycopg, "connect", inspect_options)
    with pytest.raises(StopConnect):
        create_app("postgresql+psycopg://frameout@db/frameout", "t")
