from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import psycopg
import pytest
from fastapi.testclient import TestClient

from frameout_api.healthcheck import healthy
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


def test_image_probe_checks_authenticated_readiness_and_recovers(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    requests: list[tuple[str, str | None]] = []
    status = 200
    body = b'{"status":"ok"}'

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requests.append((self.path, self.headers.get("X-Internal-Token")))
            self.send_response_only(200 if self.path == "/health" else status)
            self.send_header("Location", "/health")
            self.end_headers()
            self.wfile.write(body)

    monkeypatch.setenv("FRAMEOUT_INTERNAL_TOKEN", "private")
    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        port = server.server_port
        try:
            assert healthy(port)
            for status in (403, 503, 302):
                assert not healthy(port)
            status = 200
            for body in (b'{"status":"unavailable"}', b"private error"):
                assert not healthy(port)
            body = b'{"status":"ok"}'
            assert healthy(port)
            monkeypatch.delenv("FRAMEOUT_INTERNAL_TOKEN")
            assert healthy(port)
        finally:
            server.shutdown()
            thread.join()

    assert requests == [("/ready", "private")] * 7 + [("/health", None)]
    assert capsys.readouterr() == ("", "")
