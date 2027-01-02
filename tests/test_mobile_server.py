"""Tests for the dependency-free mobile server (HTTP API, static files, WebSocket racing).

The Android app embeds ``mobile_server.py`` through Chaquopy instead of
FastAPI; these tests keep its behaviour aligned with the main backend.
"""

from __future__ import annotations

import asyncio
import json
import socket
import sys
import threading
import time
import urllib.request
from pathlib import Path

import pytest
from websockets.asyncio.client import connect as ws_connect

ROOT = Path(__file__).resolve().parent.parent
WEB_ROOT = ROOT / "frontend"
# The canonical server lives in the Android app's Python source set; Chaquopy
# packages it verbatim on Android. Importing it here tests that exact file.
sys.path.insert(0, str(ROOT / "android" / "app" / "src" / "main" / "python"))

import mobile_server  # noqa: E402
from mobile_server import MobileServer  # noqa: E402


async def _http(port: int, raw_request: bytes) -> tuple[int, dict[str, str], bytes]:
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    writer.write(raw_request)
    await writer.drain()
    data = await asyncio.wait_for(reader.read(), timeout=10.0)
    writer.close()
    try:
        await writer.wait_closed()
    except Exception:
        pass
    head, _, body = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    status = int(lines[0].split(" ")[1])
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    return status, headers, body


def _get(port: int, path: str, method: str = "GET") -> tuple[int, dict[str, str], bytes]:
    request = f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n".encode()
    return asyncio.run(_http(port, request))


def test_http_routes_and_static_files(tmp_path):
    async def scenario():
        server = MobileServer(WEB_ROOT, tmp_path / "test.db", port=0)
        port = await server.start()
        try:
            status, headers, body = await _http(port, b"GET /?room=ABC123 HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 307 and headers["location"] == "/game/?room=ABC123"

            status, _, body = await _http(port, b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n")
            health = json.loads(body)
            assert status == 200 and health["status"] == "ok" and health["app"] == "Velocity Rush"
            assert health["total_races"] == 0
            assert set(health["multiplayer"]) == {"rooms", "online_players", "active_races"}

            status, _, body = await _http(port, b"GET /health HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200 and json.loads(body)["status"] == "ok"

            status, _, body = await _http(port, b"GET /api/config HTTP/1.1\r\nHost: 127.0.0.1:47821\r\n\r\n")
            cfg = json.loads(body)
            assert status == 200
            assert len(cfg["cars"]) == 6 and len(cfg["tracks"]) == 3
            assert cfg["defaults"]["car_id"] == "vortex-gt"
            assert cfg["limits"]["max_players"] == 8
            assert cfg["public_game_url"] == "http://127.0.0.1:47821"

            status, _, body = await _http(port, b"GET /api/leaderboard?limit=5&mode=solo&track=neon-harbor HTTP/1.1\r\nHost: x\r\n\r\n")
            board = json.loads(body)
            assert status == 200 and board["entries"] == [] and board["filters"] == {"mode": "solo", "track": "neon-harbor"}
            assert board["stats"]["total_races"] == 0

            status, _, body = await _http(port, b"GET /api/leaderboard?track=does-not-exist HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 404 and body

            status, _, body = await _http(port, b"GET /api/history?limit=3 HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200 and json.loads(body) == {"entries": []}

            status, headers, body = await _http(port, b"GET /game/ HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200
            assert headers["content-type"].startswith("text/html")
            assert headers["cache-control"] == "no-cache"
            assert b"mouse-pad" in body and b"vendor/three.min.js" in body

            status, headers, body = await _http(port, b"GET /game/js/main.js HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200 and headers["content-type"].startswith("text/javascript") and len(body) > 1000

            status, headers, body = await _http(port, b"GET /game/vendor/three.min.js HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200 and len(body) > 100_000

            # HEAD returns the real Content-Length without a body.
            status, headers, body = await _http(port, b"HEAD /game/styles.css HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 200 and body == b"" and int(headers["content-length"]) > 10_000

            # Path traversal never escapes the web root.
            for path in ("/game/..%2F..%2Fmobile_server.py", "/game/../main.py", "/assets/..%2Fbackend/config.py"):
                status, _, body = await _http(port, f"GET {path} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
                assert status == 404, path

            status, headers, _ = await _http(port, b"OPTIONS /api/config HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 204 and "GET" in headers["access-control-allow-methods"]

            status, headers, _ = await _http(port, b"POST /api/config HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 405 and "GET" in headers["allow"]

            status, _, body = await _http(port, b"GET /nope HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 404 and json.loads(body) == {"detail": "Not Found"}
        finally:
            await server.stop()

    asyncio.run(scenario())


def test_websocket_solo_race_runs_over_stdlib_server(tmp_path):
    async def scenario():
        server = MobileServer(WEB_ROOT, tmp_path / "race.db", port=0)
        port = await server.start()
        try:
            async with ws_connect(f"ws://127.0.0.1:{port}/ws") as ws:
                welcome = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                assert welcome["t"] == "welcome" and welcome["resumed"] is False and welcome["token"]

                await ws.send(json.dumps({
                    "type": "create_solo", "name": "DroidAce", "car_id": "vortex-gt",
                    "color": "cryo", "track_id": "neon-harbor", "laps": 1,
                }))

                room = None
                race_started = False
                deadline = time.monotonic() + 12
                while time.monotonic() < deadline and not race_started:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                    if msg["t"] == "room_state":
                        room = msg
                    if msg["t"] == "race_started":
                        race_started = True
                assert room is not None and room["room"]["mode"] == "solo"
                assert room["room"]["status"] == "countdown"
                assert len(room["players"]) == 6  # 1 human + 5 bots
                assert race_started

                # Hold throttle until the car is clearly moving.
                await ws.send(json.dumps({"type": "input", "up": True, "brake": False, "left": False, "right": False, "nitro": False}))
                fastest = 0.0
                while time.monotonic() < deadline and fastest < 15:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                    if msg["t"] == "s":
                        for car in msg["c"]:
                            if car[0] == 0:
                                fastest = max(fastest, float(car[4]))
                assert fastest >= 15, f"car never accelerated (speed={fastest})"

                await ws.send(json.dumps({"type": "ping", "ts": 123}))
                pong = None
                while pong is None and time.monotonic() < deadline:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                    if msg["t"] == "pong":
                        pong = msg
                assert pong is not None and pong["ct"] == 123 and pong["st"] > 0
        finally:
            await server.stop()

    asyncio.run(scenario())


def test_websocket_rejects_bad_handshake_and_origin_allowlist(tmp_path, monkeypatch):
    async def scenario():
        monkeypatch.setenv("WS_ALLOWED_ORIGINS", "https://allowed.example")
        server = MobileServer(WEB_ROOT, tmp_path / "origin.db", port=0)
        port = await server.start()
        try:
            status, _, _ = await _http(port, b"GET /ws HTTP/1.1\r\nHost: x\r\n\r\n")
            assert status == 404  # plain GET without upgrade

            async def handshake(origin: str) -> int:
                reader, writer = await asyncio.open_connection("127.0.0.1", port)
                writer.write(
                    (
                        "GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
                        f"Origin: {origin}\r\n\r\n"
                    ).encode()
                )
                await writer.drain()
                line = await asyncio.wait_for(reader.readline(), timeout=5)
                writer.close()
                return int(line.decode().split(" ")[1])

            assert await handshake("https://evil.example") == 403
            assert await handshake("https://allowed.example") == 101
        finally:
            await server.stop()

    asyncio.run(scenario())


def test_threaded_start_stop_facade(tmp_path):
    port = mobile_server.start(str(WEB_ROOT), str(tmp_path), port=0)
    try:
        assert mobile_server.is_running()
        assert port > 0
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5) as resp:
            assert json.loads(resp.read())["status"] == "ok"
        # A second start returns the same running instance.
        assert mobile_server.start(str(WEB_ROOT), str(tmp_path), port=0) == port
        assert (tmp_path / "velocity_rush.db").exists()
    finally:
        mobile_server.stop()
    assert not mobile_server.is_running()

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        assert sock.connect_ex(("127.0.0.1", port)) != 0

    # The facade can be started again after stopping (e.g. Activity recreated).
    port2 = mobile_server.start(str(WEB_ROOT), str(tmp_path), port=0)
    try:
        assert port2 > 0
    finally:
        mobile_server.stop()


def test_mobile_room_invite_link_uses_lan_address(tmp_path, monkeypatch):
    """The APK's invite link must be reachable from other devices on the Wi-Fi."""
    from backend import config as cfg

    monkeypatch.delenv("VELOCITY_PUBLIC_GAME_URL", raising=False)
    monkeypatch.delenv("VELOCITY_LAN_INVITES", raising=False)
    monkeypatch.setattr(cfg, "lan_ipv4", lambda: "192.168.50.7")

    async def scenario():
        # The Android facade binds 0.0.0.0 so LAN devices can reach the server.
        source = (ROOT / "android" / "app" / "src" / "main" / "python" / "mobile_server.py").read_text(encoding="utf-8")
        assert 'MobileServer(web_root, os.path.join(home, "velocity_rush.db"), "0.0.0.0", port)' in source
        server = MobileServer(WEB_ROOT, tmp_path / "lan.db", host="0.0.0.0", port=0)
        port = await server.start()
        try:
            async with ws_connect(f"ws://127.0.0.1:{port}/ws") as ws:
                welcome = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                assert welcome["t"] == "welcome"
                await ws.send(json.dumps({
                    "type": "create_room", "name": "PhoneHost", "car_id": "vortex-gt", "color": "cryo",
                }))
                room_msg = None
                for _ in range(20):
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                    if msg.get("t") == "room_state":
                        room_msg = msg
                        break
                assert room_msg is not None
                code = room_msg["room"]["code"]
                link = room_msg["room"]["invite_link"]
                assert link == f"http://192.168.50.7:{port}/?room={code}"

                # Clicking the invite link (root URL redirects to /game/?room=CODE).
                status, headers, _ = await _http(
                    port, f"GET /?room={code} HTTP/1.1\r\nHost: 192.168.50.7:{port}\r\n\r\n".encode()
                )
                assert status == 307 and headers["location"] == f"/game/?room={code}"
        finally:
            await server.stop()

    asyncio.run(scenario())


def test_port_fallback_when_preferred_port_is_busy(tmp_path):
    blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    blocker.bind(("127.0.0.1", 0))
    blocker.listen(1)
    busy_port = blocker.getsockname()[1]
    try:
        async def scenario():
            server = MobileServer(WEB_ROOT, tmp_path / "busy.db", port=busy_port)
            port = await server.start()
            try:
                assert port != busy_port
            finally:
                await server.stop()

        asyncio.run(scenario())
    finally:
        blocker.close()
