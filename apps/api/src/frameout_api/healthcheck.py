"""Container health probe. Only standalone installations may omit the shared token."""

import json
import os
from contextlib import closing
from http.client import HTTPConnection, HTTPException


def healthy(port: int = 8001) -> bool:
    token = os.environ.get("FRAMEOUT_INTERNAL_TOKEN")
    headers = {"X-Internal-Token": token} if token else {}
    try:
        # A direct connection ignores HTTP proxies and never follows redirects with our token.
        with closing(HTTPConnection("127.0.0.1", port, timeout=4)) as connection:
            connection.request("GET", "/ready" if token else "/health", headers=headers)
            response = connection.getresponse()
            if response.status != 200:
                return False
            body = json.load(response)
            return isinstance(body, dict) and body.get("status") == "ok"
    except (HTTPException, OSError, ValueError):
        # Docker records probe output. Keep secrets, errors and response bodies out of it.
        return False


if __name__ == "__main__":
    raise SystemExit(0 if healthy() else 1)
