"""Stateless synthetic MCP pages; one process per transport request."""
import json
import os
import signal
import sys
import time

mode, log_path = sys.argv[1:]
if mode == "ignore-terminate":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
request = json.loads(sys.stdin.readline())
params = request["params"]
cursor = params.get("cursor")
assert request["method"] == "tools/list"
assert params["_meta"]["io.modelcontextprotocol/protocolVersion"] == "2026-07-28"
with open(log_path, "a", encoding="utf-8") as log:
    log.write(json.dumps({"pid": os.getpid(), "cursor": cursor}) + "\n")

if mode == "delay-second" and cursor is not None:
    time.sleep(30)
    raise SystemExit(1)
if mode == "session-bound" and cursor is not None:
    fields = {"error": {"code": -32602, "message": "cursor belongs to different process"}}
else:
    result = {"tools": [{"name": "first" if cursor is None else "second", "inputSchema": {"type": "object"}}]}
    if cursor is None:
        result["nextCursor"] = ""
    fields = {"result": result}
print(json.dumps({"jsonrpc": "2.0", "id": request["id"], **fields}), flush=True)
# Stay alive until transport cleanup. The fixture never spawns children.
time.sleep(30)
