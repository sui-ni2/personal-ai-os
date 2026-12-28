import json
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest

from personal_ai_os_mcp import ConnectorRegistry
from personal_ai_os_mcp import transports


@contextmanager
def catalog(client, runtime, pages):
    # Exercise the normal API, SQLite status and HTTP transport; no external host.
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append(req)
            page = pages[len(requests) - 1]
            envelope = {"jsonrpc": "2.0", "id": req["id"], **page}
            body = json.dumps(envelope).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=lambda: server.serve_forever(poll_interval=0.01), daemon=True)
        thread.start()
        try:
            target = f"127.0.0.1:{server.server_port}"
            runtime.external_mcp.registry = ConnectorRegistry({}, (target,))
            created = client.post("/api/mcp/connectors", json={
                "name": "paged catalog", "transport": "http", "enabled": True,
                "endpoint": f"http://{target}/mcp", "allowed_tools": ["first"],
            })
            assert created.status_code == 201
            yield created.json()["id"], requests
        finally:
            server.shutdown()
            thread.join()


def page(*names, **metadata):
    return {"result": {"resultType": "complete", "tools": [
        {"name": name, "description": name, "inputSchema": {"type": "object"}} for name in names
    ], **metadata}}


def test_paged_catalog(client, runtime):
    pages = [page("first", nextCursor=""), page(nextCursor="中 /+= "),
             page("second", nextCursor=None)]
    with catalog(client, runtime, pages * 2) as (cid, requests):
        discovered = client.post(f"/api/mcp/connectors/{cid}/discover")
        listed = client.get(f"/api/mcp/tools?connector_id={cid}")
        assert discovered.status_code == listed.status_code == 200
        assert [tool["name"] for tool in discovered.json()["tools"]] == ["first", "second"]
        assert discovered.json()["tools"] == listed.json()["items"]
        assert discovered.json()["connector"]["allowed_tools"] == ["first"]
        assert discovered.json()["connector"]["connection_status"] == "connected"
        assert all(tool["connector_id"] == cid for tool in listed.json()["items"])
        assert [req["params"].get("cursor", "<absent>") for req in requests] == [
            "<absent>", "", "中 /+= ", "<absent>", "", "中 /+= ",
        ]
        assert len({req["id"] for req in requests}) == 6
        assert all(req["method"] == "tools/list" and req["params"]["_meta"][
            "io.modelcontextprotocol/protocolVersion"] == transports.PROTOCOL_VERSION for req in requests)


@pytest.mark.parametrize(("pages", "count", "error"), [
    ([page("first", nextCursor="a"), page(nextCursor="b"), page(nextCursor="a")], 3, "cursor"),
    ([page("first", nextCursor=123)], 1, "cursor"),
    ([page("first", nextCursor="a"), {"error": {"code": -32602, "message": "expired"}}], 2, "expired"),
    ([page("first", nextCursor="a"), {"result": {"tools": {}}}], 2, "invalid"),
    ([page("first", nextCursor="a"), page(nextCursor="b"), page(nextCursor="c")], 3, "page limit"),
    ([page("first", "second", nextCursor="a"), page("third", "fourth")], 2, "tool limit"),
])
def test_discovery_rejects_incomplete_catalogs(client, runtime, monkeypatch, pages, count, error):
    monkeypatch.setattr(transports, "MAX_DISCOVERY_PAGES", 3, raising=False)
    monkeypatch.setattr(transports, "MAX_DISCOVERED_TOOLS", 3, raising=False)
    with catalog(client, runtime, pages) as (cid, requests):
        response = client.post(f"/api/mcp/connectors/{cid}/discover")
        assert response.status_code == 502
        assert error in response.json()["detail"]
        assert "tools" not in response.json()
        status = next(x for x in client.get("/api/mcp/connectors").json()["items"] if x["id"] == cid)
        assert status["connection_status"] == "error" and status["last_seen"] is None
        assert status["allowed_tools"] == ["first"]
        assert len(requests) == count


@pytest.mark.parametrize("pages", [[page()], [page("first")], [page(nextCursor="a"), page("one", "two")]])
def test_bounded_and_unpaginated_catalogs(client, runtime, monkeypatch, pages):
    monkeypatch.setattr(transports, "MAX_DISCOVERY_PAGES", 2, raising=False)
    monkeypatch.setattr(transports, "MAX_DISCOVERED_TOOLS", 2, raising=False)
    with catalog(client, runtime, pages) as (cid, requests):
        response = client.post(f"/api/mcp/connectors/{cid}/discover")
        assert response.status_code == 200
        assert [x["name"] for x in response.json()["tools"]] == [
            x["name"] for p in pages for x in p["result"]["tools"]]
        assert len(requests) == len(pages)


def test_slow_catalog_cannot_extend_connector_deadline(client, runtime, monkeypatch):
    import asyncio

    class SlowContinuation:
        async def request(self, payload):
            if "cursor" not in payload["params"]:
                return {"jsonrpc": "2.0", **page("first", nextCursor="later")}
            await asyncio.Event().wait()

    with catalog(client, runtime, []) as (cid, _):
        client.patch(f"/api/mcp/connectors/{cid}", json={"timeout_seconds": 0.1})
        monkeypatch.setattr(runtime.external_mcp.registry, "create_transport", lambda _: SlowContinuation())
        response = client.post(f"/api/mcp/connectors/{cid}/discover")
        assert response.status_code == 502
        assert "timed out" in response.json()["detail"]


@pytest.mark.parametrize(("mode", "expected", "count"), [
    ("normal", 200, 2),
    ("delay-second", 502, 2),
    ("ignore-terminate", 502, 1),
    ("session-bound", 502, 2),
])
def test_real_stdio_pagination_and_cleanup(client, runtime, monkeypatch, tmp_path, mode, expected, count):
    import asyncio
    import os
    from pathlib import Path
    import sys

    if mode == "ignore-terminate" and os.name == "nt":
        pytest.skip("Windows Process.terminate does not send Unix SIGTERM")
    script = Path(__file__).parent / "fixtures" / "stdio_paged_mcp_server.py"
    log_path = tmp_path / "stdio-pages.jsonl"
    argv = (sys.executable, str(script), mode, str(log_path))
    runtime.external_mcp.registry = ConnectorRegistry({"test-stdio": argv})
    real_spawn = asyncio.create_subprocess_exec
    spawned = []

    async def record_spawn(*args, **kwargs):
        assert args == argv
        process = await real_spawn(*args, **kwargs)
        spawned.append(process)
        return process

    monkeypatch.setattr(transports.asyncio, "create_subprocess_exec", record_spawn)
    created = client.post("/api/mcp/connectors", json={
        "name": "stdio pages", "transport": "stdio", "command": "test-stdio",
        "allowed_tools": ["first"], "timeout_seconds": (
            0.8 if mode == "ignore-terminate" else 2 if mode == "delay-second" else 5
        ),
    })
    assert created.status_code == 201
    cid = created.json()["id"]
    try:
        response = client.post(f"/api/mcp/connectors/{cid}/discover")
        assert response.status_code == expected
        records = [json.loads(line) for line in log_path.read_text().splitlines()]
        assert [record["cursor"] for record in records] == ([None, ""] if count == 2 else [None])
        assert [record["pid"] for record in records] == [process.pid for process in spawned]
        assert len(spawned) == count
        assert all(process.returncode is not None for process in spawned)
        status = runtime.external_mcp.get(cid)
        assert status.allowed_tools == ["first"]
        if expected == 200:
            assert [tool["name"] for tool in response.json()["tools"]] == ["first", "second"]
            assert status.connection_status == "connected"
        else:
            assert "tools" not in response.json()
            assert status.connection_status == "error"
            assert status.last_seen is None
            detail = "different process" if mode == "session-bound" else "timed out"
            assert detail in response.json()["detail"]
    finally:
        # The test must reap any captured synthetic fixture even on an assertion failure.
        for process in spawned:
            if process.returncode is None:
                process.kill()
                client.portal.call(process.wait)
