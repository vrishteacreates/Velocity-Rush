"""Dependency-free HTTP + WebSocket server for Velocity Rush.

This is the server embedded in the Android app (it runs on the phone through
Chaquopy). It reuses the exact same game engine, SQLite layer and
``RoomManager`` as the FastAPI backend, but implements the three JSON routes,
static file serving and the RFC 6455 WebSocket endpoint with nothing beyond the
Python standard library. That keeps the Android build free of compiled Python
packages while the desktop / web builds keep using FastAPI.

Desktop usage (handy for testing)::

    python mobile_server.py --host 0.0.0.0 --port 8000 --web-root frontend

On Android::

    from mobile_server import start, stop
    port = start(web_root, home_dir)   # starts a daemon thread, returns port

The server listens on all interfaces so phones/laptops on the same Wi-Fi can
join a room hosted on the device through its LAN invite link.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import logging
import os
import queue
import signal
import struct
import sys
import threading
import time
import urllib.parse
from pathlib import Path
from typing import Any, Mapping

from backend.config import (
    APP_NAME,
    APP_VERSION,
    BOT_COUNT_SOLO,
    COUNTDOWN_SECONDS,
    MAX_HUMANS,
    SNAPSHOT_HZ,
    allowed_ws_origins,
    public_game_url,
)
from database.db import Database
from game_engine.cars import CAR_CATALOG, COLOR_CATALOG, DEFAULT_CAR_ID, DEFAULT_COLOR_ID
from game_engine.race import DEFAULT_LAPS, MAX_LAPS, MAX_RACERS, MIN_LAPS
from game_engine.tracks import DEFAULT_TRACK_ID, TRACK_CATALOG
from multiplayer.manager import RoomManager

logger = logging.getLogger("velocity_rush.mobile")

# A fixed localhost port keeps the browser origin (and therefore localStorage:
# driver profile, settings, sound volume) stable across app launches. If the
# port is somehow taken we fall back to the next few free ports, then ephemeral.
DEFAULT_PORT = 47821

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HTTP_HEAD = 65536
MAX_WS_MESSAGE = 1024 * 1024  # generous; the app-level limit is 4096 bytes

STATUS_TEXT = {
    101: "Switching Protocols",
    200: "OK",
    204: "No Content",
    307: "Temporary Redirect",
    400: "Bad Request",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    413: "Payload Too Large",
    426: "Upgrade Required",
    500: "Internal Server Error",
}

# Explicit MIME types so Android's minimal mimetypes database is never needed.
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
}


class WebSocketClosed(Exception):
    """The peer closed the WebSocket (or broke the framing)."""


def _json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _mime_for(path: Path) -> str:
    return MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")


def _port_candidates(port: int) -> list[int]:
    if not port:
        return [0]
    candidates = [p for p in range(port, min(port + 6, 65536))]
    candidates.append(0)
    return candidates


# ----------------------------------------------------------------------------
# HTTP helpers
# ----------------------------------------------------------------------------


async def _read_request(reader: asyncio.StreamReader) -> tuple[str, str, dict[str, str]]:
    raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=20.0)
    if len(raw) > MAX_HTTP_HEAD:
        raise ValueError("request headers too large")
    lines = raw.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    if len(parts) < 3:
        raise ValueError("malformed request line")
    method, target, _version = parts[0].upper(), parts[1], parts[2]
    headers: dict[str, str] = {}
    for line in lines[1:]:
        if not line:
            continue
        if ":" not in line:
            raise ValueError("malformed header")
        name, value = line.split(":", 1)
        headers[name.strip().lower()] = value.strip()
    return method, target, headers


def _http_bytes(
    status: int,
    body: bytes = b"",
    content_type: str = "text/plain; charset=utf-8",
    extra: Mapping[str, str] | None = None,
) -> bytes:
    head = [
        f"HTTP/1.1 {status} {STATUS_TEXT.get(status, 'OK')}",
        f"Content-Type: {content_type}",
        f"Content-Length: {len(body)}",
        "Connection: close",
        "X-Content-Type-Options: nosniff",
        "Referrer-Policy: strict-origin-when-cross-origin",
        "Access-Control-Allow-Origin: *",
    ]
    if extra:
        head.extend(f"{k}: {v}" for k, v in extra.items())
    return ("\r\n".join(head) + "\r\n\r\n").encode("latin-1") + body


async def _write_http(
    writer: asyncio.StreamWriter,
    status: int,
    body: bytes = b"",
    content_type: str = "text/plain; charset=utf-8",
    extra: Mapping[str, str] | None = None,
    *,
    include_body: bool = True,
) -> None:
    writer.write(_http_bytes(status, body, content_type, extra))
    if not include_body:
        # Content-Length still reflects the GET body; the client closes after
        # reading the headers for HEAD requests.
        pass
    try:
        await writer.drain()
    except (ConnectionError, RuntimeError):
        pass


def _json_response(status: int, payload: Any, extra: Mapping[str, str] | None = None) -> tuple[int, bytes, str, dict[str, str]]:
    return status, _json_bytes(payload), "application/json; charset=utf-8", dict(extra or {})


# ----------------------------------------------------------------------------
# RFC 6455 WebSocket connection (server side, text messages)
# ----------------------------------------------------------------------------


class WebSocketConnection:
    """Minimal server-side WebSocket matching the interface RoomManager expects.

    ``RoomManager`` only calls ``await websocket.send_text(text)`` and
    ``await websocket.close(code=...)``, and feeds received text to
    ``handle_message``. Reading happens in one task; writing is serialised
    with a lock because closes can come from the connect path.
    """

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.reader = reader
        self.writer = writer
        self.closed = False
        self._transport_closed = False
        self._write_lock = asyncio.Lock()

    async def _write_frame(self, opcode: int, payload: bytes = b"") -> None:
        header = bytearray([0x80 | opcode])
        length = len(payload)
        if length < 126:
            header.append(length)
        elif length < 65536:
            header.append(126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(127)
            header.extend(struct.pack("!Q", length))
        async with self._write_lock:
            if self._transport_closed or self.writer.is_closing():
                return
            try:
                self.writer.write(bytes(header) + payload)
                await self.writer.drain()
            except (ConnectionError, RuntimeError, OSError):
                self._transport_closed = True

    async def send_text(self, text: str) -> None:
        if self.closed:
            return
        await self._write_frame(0x1, text.encode("utf-8"))

    async def close(self, code: int = 1000, reason: str = "") -> None:
        if self.closed:
            return
        self.closed = True
        payload = struct.pack("!H", int(code) & 0xFFFF) + reason.encode("utf-8")[:120]
        await self._write_frame(0x8, payload)

    async def _read_exact(self, n: int) -> bytes:
        try:
            return await self.reader.readexactly(n)
        except asyncio.IncompleteReadError as exc:
            raise WebSocketClosed("connection closed") from exc

    async def _read_frame(self) -> tuple[bool, int, bytes]:
        b1, b2 = await self._read_exact(2)
        fin = bool(b1 & 0x80)
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F
        if length == 126:
            length = struct.unpack("!H", await self._read_exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await self._read_exact(8))[0]
        if length > MAX_WS_MESSAGE:
            raise WebSocketClosed("frame too large")
        mask = await self._read_exact(4) if masked else b""
        payload = bytearray(await self._read_exact(length)) if length else bytearray()
        if masked:
            for i in range(length):
                payload[i] ^= mask[i & 3]
        return fin, opcode, bytes(payload)

    async def receive_text(self) -> str:
        while True:
            fin, opcode, payload = await self._read_frame()
            if opcode == 0x8:  # close
                try:
                    await self._write_frame(0x8, payload[:2])
                except Exception:
                    pass
                raise WebSocketClosed("client closed")
            if opcode == 0x9:  # ping -> pong
                await self._write_frame(0xA, payload)
                continue
            if opcode == 0xA:  # pong
                continue
            if opcode == 0x1:  # text (possibly fragmented)
                data = bytearray(payload)
                while not fin:
                    fin2, op2, part = await self._read_frame()
                    if op2 == 0x8:
                        raise WebSocketClosed("client closed")
                    if op2 == 0x9:
                        await self._write_frame(0xA, part)
                        continue
                    if op2 != 0x0:
                        raise WebSocketClosed("protocol error")
                    data.extend(part)
                    if len(data) > MAX_WS_MESSAGE:
                        raise WebSocketClosed("message too large")
                    fin = fin2
                try:
                    return data.decode("utf-8")
                except UnicodeDecodeError as exc:
                    raise WebSocketClosed("invalid utf-8") from exc
            # Binary frames and unexpected continuations are not part of the protocol.
            raise WebSocketClosed(f"unsupported opcode {opcode}")

    async def close_transport(self) -> None:
        self._transport_closed = True
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except Exception:
            pass


# ----------------------------------------------------------------------------
# Application routes
# ----------------------------------------------------------------------------


class LiteApp:
    """The JSON API and static files, wired to the shared RoomManager."""

    def __init__(self, web_root: Path, db: Database) -> None:
        self.web_root = web_root.expanduser().resolve()
        self.db = db
        self.manager = RoomManager(db)

    # -- JSON API ---------------------------------------------------------
    def health(self) -> dict[str, Any]:
        return {
            "status": "ok",
            "app": APP_NAME,
            "version": APP_VERSION,
            "server_time": time.time() * 1000.0,
            "multiplayer": self.manager.stats(),
            "total_races": self.db.total_races(),
        }

    def game_config(self, headers: Mapping[str, str]) -> dict[str, Any]:
        return {
            "app": APP_NAME,
            "version": APP_VERSION,
            "cars": CAR_CATALOG,
            "colors": COLOR_CATALOG,
            "tracks": [track.to_public_dict() for track in TRACK_CATALOG.values()],
            "defaults": {
                "car_id": DEFAULT_CAR_ID,
                "color_id": DEFAULT_COLOR_ID,
                "track_id": DEFAULT_TRACK_ID,
                "laps": DEFAULT_LAPS,
                "name": "Racer",
            },
            "limits": {
                "min_laps": MIN_LAPS,
                "max_laps": MAX_LAPS,
                "max_players": MAX_RACERS,
                "max_humans": MAX_HUMANS,
                "solo_bots": BOT_COUNT_SOLO,
                "countdown_seconds": COUNTDOWN_SECONDS,
                "snapshot_hz": SNAPSHOT_HZ,
            },
            "public_game_url": public_game_url(headers, "http"),
        }

    def leaderboard(self, query: dict[str, list[str]]) -> tuple[int, Any]:
        def first(name: str, default: str = "") -> str:
            values = query.get(name) or []
            return values[0] if values else default

        try:
            limit = int(first("limit", "25"))
        except ValueError:
            limit = 25
        limit = max(1, min(100, limit))
        mode = first("mode") or None
        if mode is not None and mode not in ("solo", "multi"):
            return 422, {"detail": "mode must be 'solo' or 'multi'"}
        track = first("track") or None
        track_id: str | None = None
        if track:
            if track not in TRACK_CATALOG:
                return 404, {"detail": "Unknown track id"}
            track_id = track
        entries = self.db.leaderboard(limit=limit, mode=mode, track_id=track_id)
        return 200, {
            "entries": entries,
            "stats": self.db.stats(),
            "filters": {"mode": mode, "track": track_id},
            "generated_at": time.time() * 1000.0,
        }

    def history(self, query: dict[str, list[str]]) -> tuple[int, Any]:
        values = query.get("limit") or ["12"]
        try:
            limit = int(values[0])
        except ValueError:
            limit = 12
        limit = max(1, min(50, limit))
        return 200, {"entries": self.db.history(limit=limit)}

    # -- Static files -----------------------------------------------------
    def static_file(self, base: Path, rel: str) -> tuple[int, bytes, str, dict[str, str]] | None:
        """Resolve ``rel`` under ``base`` safely. Returns None when missing."""
        rel = urllib.parse.unquote(rel)
        if "\x00" in rel or "\\" in rel:
            return None
        parts = [segment for segment in rel.split("/") if segment not in ("", ".")]
        if any(segment == ".." for segment in parts):
            return None
        if not parts or rel.endswith("/"):
            parts.append("index.html")
        base = base.resolve()
        try:
            resolved = base.joinpath(*parts).resolve()
        except OSError:
            return None
        if resolved != base and base not in resolved.parents:
            return None
        if resolved.is_dir():
            resolved = resolved / "index.html"
        if not resolved.is_file():
            return None
        try:
            body = resolved.read_bytes()
        except OSError:
            return None
        headers = {"Cache-Control": "no-cache"} if base.name == "game" or "game" in parts[:1] else {}
        return 200, body, _mime_for(resolved), headers

    def route(self, method: str, target: str, headers: Mapping[str, str]) -> tuple[int, bytes, str, dict[str, str]]:
        split = urllib.parse.urlsplit(target)
        path = split.path
        query = urllib.parse.parse_qs(split.query, keep_blank_values=True)
        if path == "/":
            location = "/game/" + (f"?{split.query}" if split.query else "")
            return 307, b"", "text/plain; charset=utf-8", {"Location": location, "Cache-Control": "no-cache"}
        if path in ("/api/health", "/health"):
            status, payload, ctype, extra = _json_response(200, self.health())
            return status, payload, ctype, extra
        if path == "/api/config":
            status, payload, ctype, extra = _json_response(200, self.game_config(headers))
            return status, payload, ctype, extra
        if path == "/api/leaderboard":
            status, payload = self.leaderboard(query)
            return status, _json_bytes(payload), "application/json; charset=utf-8", {}
        if path == "/api/history":
            status, payload = self.history(query)
            return status, _json_bytes(payload), "application/json; charset=utf-8", {}
        if path == "/game":
            location = "/game/" + (f"?{split.query}" if split.query else "")
            return 307, b"", "text/plain; charset=utf-8", {"Location": location, "Cache-Control": "no-cache"}
        if path.startswith("/game/"):
            found = self.static_file(self.web_root / "game", path[len("/game/"):])
            if found is not None:
                return found
        elif path.startswith("/assets/"):
            found = self.static_file(self.web_root / "assets", path[len("/assets/"):])
            if found is not None:
                return found
        return 404, _json_bytes({"detail": "Not Found"}), "application/json; charset=utf-8", {}


# ----------------------------------------------------------------------------
# Server
# ----------------------------------------------------------------------------


class MobileServer:
    def __init__(
        self,
        web_root: str | os.PathLike[str],
        db_path: str | os.PathLike[str],
        host: str = "127.0.0.1",
        port: int = DEFAULT_PORT,
    ) -> None:
        self.web_root = Path(web_root)
        self.db = Database(db_path)
        self.app = LiteApp(self.web_root, self.db)
        self.host = host
        self.requested_port = port
        self.port: int | None = None
        self.server: asyncio.AbstractServer | None = None
        self._clients: set[asyncio.Task[Any]] = set()
        self._stopped = False

    async def start(self) -> int:
        error: OSError | None = None
        for candidate in _port_candidates(self.requested_port):
            try:
                self.server = await asyncio.start_server(
                    self._client_entry, self.host, candidate, limit=MAX_HTTP_HEAD
                )
                break
            except OSError as exc:
                error = exc
        if self.server is None:
            raise error or OSError("could not bind server socket")
        sockets = self.server.sockets or []
        self.port = int(sockets[0].getsockname()[1]) if sockets else self.requested_port
        logger.info(
            "Velocity Rush mobile server listening on http://%s:%s (web_root=%s, db=%s)",
            self.host,
            self.port,
            self.web_root,
            self.db.path,
        )
        return self.port

    async def stop(self) -> None:
        if self._stopped:
            return
        self._stopped = True
        if self.server is not None:
            self.server.close()
            try:
                await self.server.wait_closed()
            except Exception:
                pass
        tasks = [task for task in self._clients if not task.done() and task is not asyncio.current_task()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self.app.manager.shutdown()

    # -- Connection handling ---------------------------------------------
    async def _client_entry(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        task = asyncio.current_task()
        if task is not None:
            self._clients.add(task)
        try:
            await self._handle_client(reader, writer)
        except asyncio.CancelledError:
            raise
        except (WebSocketClosed, ConnectionError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError, ValueError, OSError):
            pass
        except Exception:
            logger.exception("Client handler failed")
        finally:
            if task is not None:
                self._clients.discard(task)
            try:
                writer.close()
            except Exception:
                pass

    async def _handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        method, target, headers = await _read_request(reader)
        path = urllib.parse.urlsplit(target).path
        if headers.get("upgrade", "").lower() == "websocket":
            if path != "/ws":
                await _write_http(writer, 404, _json_bytes({"detail": "Not Found"}), "application/json; charset=utf-8")
                return
            await self._handle_websocket(reader, writer, target, headers)
            return
        if method == "OPTIONS":
            await _write_http(
                writer,
                204,
                b"",
                "text/plain; charset=utf-8",
                {
                    "Access-Control-Allow-Methods": "GET, OPTIONS",
                    "Access-Control-Allow-Headers": "*",
                    "Access-Control-Max-Age": "600",
                },
            )
            return
        if method not in ("GET", "HEAD"):
            await _write_http(
                writer,
                405,
                _json_bytes({"detail": "Method Not Allowed"}),
                "application/json; charset=utf-8",
                {"Allow": "GET, HEAD, OPTIONS"},
            )
            return
        status, body, content_type, extra = self.app.route(method, target, headers)
        if method == "HEAD":
            # Send the headers with the real Content-Length but no body.
            head_only = _http_bytes(status, body, content_type, extra).split(b"\r\n\r\n", 1)[0] + b"\r\n\r\n"
            writer.write(head_only)
            await writer.drain()
            return
        await _write_http(writer, status, body, content_type, extra)

    async def _handle_websocket(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        target: str,
        headers: Mapping[str, str],
    ) -> None:
        key = headers.get("sec-websocket-key", "")
        version = headers.get("sec-websocket-version", "")
        if not key or version != "13" or headers.get("upgrade", "").lower() != "websocket":
            await _write_http(writer, 400, _json_bytes({"detail": "Invalid WebSocket handshake"}), "application/json; charset=utf-8")
            return
        allowed = allowed_ws_origins()
        origin = headers.get("origin", "").rstrip("/")
        if allowed is not None and origin not in allowed:
            await _write_http(writer, 403, _json_bytes({"detail": "Origin not allowed"}), "application/json; charset=utf-8")
            return
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        writer.write(
            (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode("latin-1")
        )
        await writer.drain()

        query = urllib.parse.parse_qs(urllib.parse.urlsplit(target).query)
        token = ((query.get("token") or [""])[0] or "").strip()[:128]
        base_url = public_game_url(headers, "http", prefer_lan=True)
        ws = WebSocketConnection(reader, writer)
        conn = await self.app.manager.connect(ws, token, base_url)
        try:
            while True:
                raw = await ws.receive_text()
                await self.app.manager.handle_message(conn, raw)
        except WebSocketClosed:
            pass
        except (ConnectionError, asyncio.IncompleteReadError, OSError):
            pass
        finally:
            try:
                await self.app.manager.disconnect(conn)
            finally:
                await ws.close_transport()


# ----------------------------------------------------------------------------
# Threaded facade used by the Android app (and handy in scripts)
# ----------------------------------------------------------------------------


_LIVE_LOCK = threading.Lock()
_LIVE: dict[str, Any] | None = None


def start(web_root: str, home: str, port: int = DEFAULT_PORT) -> int:
    """Start the server on a daemon thread and return the bound port.

    ``home`` is the app's private files directory on Android; the SQLite
    database is stored at ``<home>/velocity_rush.db``.
    """
    global _LIVE
    with _LIVE_LOCK:
        if _LIVE is not None:
            return int(_LIVE["port"])
        ready: queue.Queue[tuple[Any, ...]] = queue.Queue(maxsize=1)

        def runner() -> None:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            stop_event = asyncio.Event()
            # Bind all interfaces: the WebView still uses 127.0.0.1, while
            # friends on the same Wi-Fi can open the invite link (LAN IP:port).
            server = MobileServer(web_root, os.path.join(home, "velocity_rush.db"), "0.0.0.0", port)

            async def main() -> None:
                await server.start()
                ready.put(("ok", server.port, loop, stop_event))
                try:
                    await stop_event.wait()
                finally:
                    await server.stop()

            try:
                loop.run_until_complete(main())
            except BaseException as exc:  # pragma: no cover - surfaced to Android
                ready.put(("error", f"{type(exc).__name__}: {exc}", loop, stop_event))
            finally:
                try:
                    loop.close()
                except Exception:
                    pass

        thread = threading.Thread(target=runner, name="velocity-rush-server", daemon=True)
        thread.start()
        try:
            status, value, loop, stop_event = ready.get(timeout=30.0)
        except queue.Empty as exc:
            raise RuntimeError("Velocity Rush server did not start in time") from exc
        if status != "ok":
            raise RuntimeError(f"Velocity Rush server failed to start: {value}")
        _LIVE = {"port": int(value), "loop": loop, "stop_event": stop_event, "thread": thread}
        return int(value)


def stop(timeout: float = 8.0) -> None:
    """Ask the threaded server to shut down (safe to call from any thread)."""
    global _LIVE
    with _LIVE_LOCK:
        live = _LIVE
        _LIVE = None
    if live is None:
        return
    try:
        live["loop"].call_soon_threadsafe(live["stop_event"].set)
    except RuntimeError:
        pass
    live["thread"].join(timeout)


def is_running() -> bool:
    with _LIVE_LOCK:
        return _LIVE is not None


# ----------------------------------------------------------------------------
# Standalone entry point (desktop testing)
# ----------------------------------------------------------------------------


async def _serve(host: str, port: int, web_root: str, db_path: str) -> None:
    server = MobileServer(web_root, db_path, host, port)
    await server.start()
    loop = asyncio.get_running_loop()
    stop_event = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except (NotImplementedError, RuntimeError):  # pragma: no cover - Windows
            pass
    try:
        serve_task = asyncio.create_task(server.server.serve_forever())  # type: ignore[union-attr]
        wait_task = asyncio.create_task(stop_event.wait())
        done, pending = await asyncio.wait({serve_task, wait_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    finally:
        await server.stop()


def main(argv: list[str] | None = None) -> int:  # pragma: no cover - CLI glue
    parser = argparse.ArgumentParser(description="Velocity Rush dependency-free server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--web-root", default=str(Path(__file__).resolve().parent / "frontend"))
    parser.add_argument("--db", default=os.environ.get("VELOCITY_DB_PATH") or "data/velocity_rush.db")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        asyncio.run(_serve(args.host, args.port, args.web_root, args.db))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
