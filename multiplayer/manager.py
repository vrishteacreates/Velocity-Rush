"""Room manager and WebSocket protocol implementation.

Design highlights
-----------------
* Server-authoritative: clients only send 5 booleans (throttle, brake, left,
  right, nitro). Positions, collisions, checkpoints, lap counts and results are
  computed by the 60 Hz game loop running here.
* Per-room asyncio loop with a fixed-timestep accumulator, 30 Hz snapshots.
* Outbound messages go through a bounded per-connection queue so one slow
  client can never stall a race.
* Reconnection tokens let a refreshed tab reclaim its car during a grace window.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from game_engine.ai import pick_bot_roster
from game_engine.cars import DEFAULT_CAR_ID, DEFAULT_COLOR_ID, get_car, get_color
from game_engine.physics import RaceInput
from game_engine.race import (
    DEFAULT_LAPS,
    MAX_LAPS,
    MAX_RACERS,
    MIN_LAPS,
    Race,
    RaceConfig,
    Racer,
)
from game_engine.tracks import DEFAULT_TRACK_ID, get_track

from backend.config import (
    APP_VERSION,
    BOT_COUNT_SOLO,
    COUNTDOWN_SECONDS,
    FINISHED_RECONNECT_GRACE,
    FINISH_GRACE_SECONDS,
    FINISH_WINDOW_SECONDS,
    LOBBY_RECONNECT_GRACE,
    MAX_HUMANS,
    MAX_INPUT_HZ,
    MAX_MESSAGE_BYTES,
    MAX_SOLO_BOTS,
    MIN_MULTIPLAYER_HUMANS,
    RACE_RECONNECT_GRACE,
    ROOM_CODE_ALPHABET,
    ROOM_CODE_LENGTH,
    ROOM_IDLE_TIMEOUT,
    ROOM_MAX_AGE,
    SIM_DT,
    SNAPSHOT_INTERVAL,
    normalize_name,
    normalize_room_code,
)

logger = logging.getLogger("velocity_rush.multiplayer")

POINTS_BY_POSITION = {1: 10, 2: 7, 3: 5, 4: 3, 5: 2, 6: 1}


def now_ms() -> float:
    return time.time() * 1000.0


def _json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False)


class Connection:
    """One live WebSocket plus its bounded outbound queue."""

    def __init__(self, websocket: Any, base_url: str) -> None:
        self.websocket = websocket
        self.base_url = base_url
        self.queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=300)
        self.sender_task: asyncio.Task[None] | None = None
        self.closed = False
        self.player_id: str = ""
        self.token: str = ""
        self.room: Room | None = None
        self.player: Player | None = None
        self.last_seen: float = time.monotonic()
        self.last_input: float = 0.0
        self.action_times: deque[float] = deque(maxlen=80)

    def start(self) -> None:
        self.sender_task = asyncio.create_task(self._sender(), name="vr-sender")

    def send(self, payload: dict[str, Any] | str) -> None:
        if self.closed:
            return
        text = payload if isinstance(payload, str) else _json(payload)
        try:
            self.queue.put_nowait(text)
        except asyncio.QueueFull:
            # Drop the oldest queued item (likely an old snapshot) and retry.
            try:
                self.queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
            try:
                self.queue.put_nowait(text)
            except asyncio.QueueFull:
                pass

    async def _sender(self) -> None:
        try:
            while True:
                item = await self.queue.get()
                if item is None:
                    break
                await self.websocket.send_text(item)
        except asyncio.CancelledError:
            pass
        except Exception:
            # The receiver loop will notice the closed socket and clean up.
            pass

    def stop(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self.queue.put_nowait(None)
            except asyncio.QueueFull:
                pass


@dataclass
class Player:
    player_id: str
    token: str | None
    name: str
    car_id: str
    color: str
    slot: int
    is_bot: bool = False
    ready: bool = False
    connected: bool = True
    conn: Connection | None = None
    disconnect_deadline: float | None = None

    def public(self, room: "Room") -> dict[str, Any]:
        return {
            "player_id": self.player_id,
            "slot": self.slot,
            "name": self.name,
            "car_id": self.car_id,
            "color": self.color,
            "ready": self.ready,
            "connected": self.connected and (self.conn is not None or self.is_bot),
            "is_bot": self.is_bot,
            "is_host": room.host_id == self.player_id,
        }


@dataclass
class Room:
    code: str
    mode: str  # 'multi' | 'solo'
    host_id: str | None
    base_url: str
    track_id: str = DEFAULT_TRACK_ID
    laps: int = DEFAULT_LAPS
    status: str = "lobby"  # lobby | countdown | racing | finished
    players: dict[str, Player] = field(default_factory=dict)
    created_mono: float = field(default_factory=time.monotonic)
    last_activity_mono: float = field(default_factory=time.monotonic)
    countdown_start_mono: float | None = None
    countdown_start_epoch_ms: float | None = None
    countdown_duration_ms: int = int(COUNTDOWN_SECONDS * 1000)
    race: Race | None = None
    race_started_iso: str | None = None
    race_id: int | None = None
    last_results: list[dict[str, Any]] | None = None
    last_finish_reason: str | None = None
    sim_accumulator: float = 0.0
    last_snapshot_mono: float = 0.0
    pending_events: list[list[Any]] = field(default_factory=list)
    end_deadline_mono: float | None = None
    finish_window_deadline_mono: float | None = None
    closed: bool = False
    task: asyncio.Task[None] | None = None

    def human_players(self, connected_only: bool = False) -> list[Player]:
        humans = [p for p in self.players.values() if not p.is_bot]
        if connected_only:
            humans = [p for p in humans if p.conn is not None and p.connected]
        return sorted(humans, key=lambda p: p.slot)

    def invite_link(self) -> str | None:
        if self.mode != "multi":
            return None
        return f"{self.base_url}/?room={self.code}"


class RoomManager:
    def __init__(self, db: Any) -> None:
        self.db = db
        self.rooms: dict[str, Room] = {}
        self.tokens: dict[str, tuple[str, str]] = {}  # token -> (room_code, player_id)
        self.connections: dict[int, Connection] = {}
        self._closing = False

    # ==================================================================
    # Connection lifecycle
    # ==================================================================
    async def connect(self, websocket: Any, token: str | None, base_url: str) -> Connection:
        conn = Connection(websocket, base_url)
        conn.last_seen = time.monotonic()
        self.connections[id(conn)] = conn
        conn.start()

        token = (token or "").strip()[:128]
        existing = self.tokens.get(token) if token else None
        room: Room | None = None
        player: Player | None = None
        if existing:
            room = self.rooms.get(existing[0])
            if room and not room.closed:
                player = room.players.get(existing[1])

        resumed = False
        if room is not None and player is not None and not player.is_bot:
            old_conn = player.conn
            if old_conn is not None and old_conn is not conn:
                # A refresh or second tab reclaimed the seat: retire the old socket.
                old_conn.room = None
                old_conn.player = None
                old_conn.stop()
                try:
                    await old_conn.websocket.close(code=4001)
                except Exception:
                    pass
            player.conn = conn
            player.connected = True
            player.disconnect_deadline = None
            if room.race is not None and room.status in ("countdown", "racing", "finished"):
                # Hand control of the car back to the returning driver; inputs
                # are ignored by the simulation while `connected` is False.
                room.race.set_connected(player.player_id, True)
            conn.player_id = player.player_id
            conn.token = player.token or token
            conn.room = room
            conn.player = player
            self._ensure_host(room, prefer=player.player_id)
            room.last_activity_mono = time.monotonic()
            resumed = True
            conn.send(
                {
                    "t": "welcome",
                    "player_id": player.player_id,
                    "token": conn.token,
                    "resumed": True,
                    "server_time": now_ms(),
                    "version": APP_VERSION,
                }
            )
            self._send_room_state(room, conn)
            if room.status == "racing" and room.race is not None:
                conn.send(room.race.snapshot_payload())
            if room.status == "finished" and room.last_results is not None:
                conn.send(self._results_payload(room, saved=room.race_id is not None))
            self._broadcast_room_state(room)
        else:
            conn.token = secrets.token_urlsafe(24)
            conn.player_id = uuid.uuid4().hex[:12]
            conn.send(
                {
                    "t": "welcome",
                    "player_id": conn.player_id,
                    "token": conn.token,
                    "resumed": False,
                    "server_time": now_ms(),
                    "version": APP_VERSION,
                }
            )
        return conn

    async def disconnect(self, conn: Connection) -> None:
        self.connections.pop(id(conn), None)
        conn.stop()
        task = conn.sender_task
        if task is not None and task is not asyncio.current_task():
            task.cancel()
        room = conn.room
        player = conn.player
        conn.room = None
        conn.player = None
        if room is None or player is None or room.closed:
            return
        if player.conn is not conn:
            return  # seat was already reclaimed by a newer connection
        now = time.monotonic()
        player.conn = None
        player.connected = False
        player.ready = False
        if room.status == "lobby":
            player.disconnect_deadline = now + LOBBY_RECONNECT_GRACE
        elif room.status in ("countdown", "racing"):
            player.disconnect_deadline = now + RACE_RECONNECT_GRACE
            if room.race is not None:
                room.race.set_connected(player.player_id, False)
        else:
            player.disconnect_deadline = now + FINISHED_RECONNECT_GRACE
        if room.host_id == player.player_id:
            room.host_id = None
            self._ensure_host(room)
        room.last_activity_mono = now
        if room.code in self.rooms:
            self._broadcast_room_state(room)

    def _ensure_host(self, room: Room, prefer: str | None = None) -> None:
        current = room.players.get(room.host_id) if room.host_id else None
        if current is not None and not current.is_bot and current.conn is not None:
            return
        candidates = sorted(
            [p for p in room.players.values() if not p.is_bot and p.conn is not None and p.connected],
            key=lambda p: p.slot,
        )
        if not candidates:
            room.host_id = None
            return
        if prefer:
            for p in candidates:
                if p.player_id == prefer:
                    room.host_id = p.player_id
                    return
        room.host_id = candidates[0].player_id

    # ==================================================================
    # Inbound messages
    # ==================================================================
    async def handle_message(self, conn: Connection, raw: str | bytes) -> None:
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="ignore")
        if len(raw) > MAX_MESSAGE_BYTES:
            conn.send(self._error("message_too_large", "Message too large."))
            return
        conn.last_seen = time.monotonic()
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            conn.send(self._error("invalid_json", "Malformed message."))
            return
        if not isinstance(data, dict):
            conn.send(self._error("invalid_message", "Message must be a JSON object."))
            return
        mtype = data.get("type")
        if not isinstance(mtype, str):
            conn.send(self._error("invalid_message", "Missing message type."))
            return

        try:
            if mtype == "ping":
                conn.send({"t": "pong", "ct": data.get("ts"), "st": now_ms()})
                return
            if mtype == "input":
                self._handle_input(conn, data)
                return
            if not self._rate_limit_ok(conn):
                conn.send(self._error("rate_limited", "Slow down — too many requests."))
                return
            if mtype == "create_room":
                await self._handle_create_room(conn, data)
            elif mtype == "create_solo":
                await self._handle_create_solo(conn, data)
            elif mtype == "join_room":
                await self._handle_join_room(conn, data)
            elif mtype == "leave_room":
                await self._leave_room(conn, notify=True)
            elif mtype == "set_ready":
                self._handle_set_ready(conn, data)
            elif mtype == "update_player":
                self._handle_update_player(conn, data)
            elif mtype == "set_config":
                self._handle_set_config(conn, data)
            elif mtype == "start_race":
                self._handle_start_race(conn)
            elif mtype == "kick_player":
                await self._handle_kick_player(conn, data)
            elif mtype == "race_again":
                self._handle_race_again(conn)
            elif mtype == "return_to_lobby":
                self._handle_return_to_lobby(conn)
            elif mtype == "request_state":
                self._handle_request_state(conn)
            else:
                conn.send(self._error("unknown_type", f"Unknown message type: {mtype[:24]}"))
        except Exception:
            logger.exception("Failed to handle message type=%s", mtype)
            conn.send(self._error("internal_error", "Something went wrong on the server."))

    def _rate_limit_ok(self, conn: Connection) -> bool:
        now = time.monotonic()
        while conn.action_times and now - conn.action_times[0] > 1.0:
            conn.action_times.popleft()
        if len(conn.action_times) >= 24:
            return False
        conn.action_times.append(now)
        return True

    @staticmethod
    def _error(code: str, message: str) -> dict[str, Any]:
        return {"t": "error", "code": code, "message": message}

    def _handle_input(self, conn: Connection, data: dict[str, Any]) -> None:
        now = time.monotonic()
        if now - conn.last_input < (1.0 / MAX_INPUT_HZ):
            return
        conn.last_input = now
        room = conn.room
        player = conn.player
        if room is None or player is None or room.closed:
            return
        if room.status != "racing" or room.race is None:
            return
        racer = room.race.racer(player.player_id)
        if racer is None or racer.retired or not racer.connected:
            return
        # Only the whitelisted control booleans are read; anything else (x, y,
        # speed, lap...) a malicious client might send is ignored.
        room.race.set_input(player.player_id, RaceInput.from_message(data))

    # ------------------------------------------------------------------
    # Room creation / joining
    # ------------------------------------------------------------------
    def _new_code(self, solo: bool = False) -> str:
        for _ in range(100):
            if solo:
                code = "S" + "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LENGTH - 1))
            else:
                code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LENGTH))
            if code not in self.rooms:
                return code
        raise RuntimeError("Could not allocate a unique room code")

    def _ensure_connection_identity(self, conn: Connection) -> None:
        if not conn.player_id:
            conn.player_id = uuid.uuid4().hex[:12]
        if not conn.token:
            conn.token = secrets.token_urlsafe(24)

    async def _detach_from_current_room(self, conn: Connection) -> None:
        if conn.room is not None and conn.player is not None:
            await self._leave_room(conn, notify=False)

    async def _handle_create_room(self, conn: Connection, data: dict[str, Any]) -> None:
        await self._detach_from_current_room(conn)
        self._ensure_connection_identity(conn)
        name = normalize_name(data.get("name"), fallback="Racer")
        car_id = get_car(data.get("car_id"))["id"]
        color_id = get_color(data.get("color"))["id"]
        code = self._new_code()
        now = time.monotonic()
        room = Room(code=code, mode="multi", host_id=conn.player_id, base_url=conn.base_url, created_mono=now, last_activity_mono=now)
        player = Player(
            player_id=conn.player_id,
            token=conn.token,
            name=name,
            car_id=car_id,
            color=color_id,
            slot=0,
            ready=False,
            connected=True,
            conn=conn,
        )
        room.players[player.player_id] = player
        conn.room = room
        conn.player = player
        self.rooms[code] = room
        self.tokens[conn.token] = (code, player.player_id)
        self._start_room_loop(room)
        self._broadcast_room_state(room)

    async def _handle_create_solo(self, conn: Connection, data: dict[str, Any]) -> None:
        await self._detach_from_current_room(conn)
        self._ensure_connection_identity(conn)
        name = normalize_name(data.get("name"), fallback="Racer")
        car_id = get_car(data.get("car_id"))["id"]
        color_id = get_color(data.get("color"))["id"]
        track_id = get_track(data.get("track_id")).id
        laps = self._clamp_laps(data.get("laps", DEFAULT_LAPS))
        code = self._new_code(solo=True)
        now = time.monotonic()
        room = Room(
            code=code,
            mode="solo",
            host_id=conn.player_id,
            base_url=conn.base_url,
            track_id=track_id,
            laps=laps,
            created_mono=now,
            last_activity_mono=now,
        )
        human = Player(
            player_id=conn.player_id,
            token=conn.token,
            name=name,
            car_id=car_id,
            color=color_id,
            slot=0,
            ready=True,
            connected=True,
            conn=conn,
        )
        room.players[human.player_id] = human
        conn.room = room
        conn.player = human
        self.rooms[code] = room
        self.tokens[conn.token] = (code, human.player_id)
        roster = pick_bot_roster(min(MAX_SOLO_BOTS, BOT_COUNT_SOLO), seed=int.from_bytes(secrets.token_bytes(4), "big"))
        for idx, bot in enumerate(roster, start=1):
            bot_id = f"bot-{code}-{idx}"
            room.players[bot_id] = Player(
                player_id=bot_id,
                token=None,
                name=str(bot["name"]),
                car_id=get_car(bot["car_id"])["id"],
                color=get_color(bot["color"])["id"],
                slot=idx,
                is_bot=True,
                ready=True,
                connected=True,
            )
            room.players[bot_id].bot_profile = bot  # type: ignore[attr-defined]
        self._start_room_loop(room)
        self._begin_countdown(room, now)

    async def _handle_join_room(self, conn: Connection, data: dict[str, Any]) -> None:
        code = normalize_room_code(data.get("code"))
        room = self.rooms.get(code)
        if room is None or room.closed or room.mode != "multi":
            conn.send(self._error("room_not_found", "No room found with that code. Check the code and try again."))
            return
        await self._detach_from_current_room(conn)
        self._ensure_connection_identity(conn)
        if room.status == "countdown" or room.status == "racing":
            conn.send(self._error("race_in_progress", "That race is already in progress. Wait for the host to return to the lobby."))
            return
        if room.status == "finished":
            conn.send(self._error("race_finished", "That race just finished. Ask the host to return to the lobby or create a new room."))
            return
        if room.status != "lobby":
            conn.send(self._error("room_unavailable", "That room is not accepting drivers right now."))
            return
        if len(room.human_players()) >= MAX_HUMANS:
            conn.send(self._error("room_full", "This room is full (8 drivers maximum)."))
            return
        name = normalize_name(data.get("name"), fallback="Racer")
        existing_names = {p.name.casefold() for p in room.players.values()}
        if name.casefold() in existing_names:
            conn.send(self._error("name_taken", "That driver name is already in this room. Pick another one."))
            return
        car_id = get_car(data.get("car_id"))["id"]
        color_id = get_color(data.get("color"))["id"]
        slot = self._next_free_slot(room)
        player = Player(
            player_id=conn.player_id,
            token=conn.token,
            name=name,
            car_id=car_id,
            color=color_id,
            slot=slot,
            ready=False,
            connected=True,
            conn=conn,
        )
        room.players[player.player_id] = player
        conn.room = room
        conn.player = player
        self.tokens[conn.token] = (room.code, player.player_id)
        room.last_activity_mono = time.monotonic()
        self._broadcast_room_state(room)

    @staticmethod
    def _next_free_slot(room: Room) -> int:
        used = {p.slot for p in room.players.values()}
        for slot in range(MAX_RACERS):
            if slot not in used:
                return slot
        return len(used)

    @staticmethod
    def _clamp_laps(value: Any) -> int:
        try:
            laps = int(value)
        except (TypeError, ValueError):
            laps = DEFAULT_LAPS
        return max(MIN_LAPS, min(MAX_LAPS, laps))

    # ------------------------------------------------------------------
    # Lobby actions
    # ------------------------------------------------------------------
    def _handle_set_ready(self, conn: Connection, data: dict[str, Any]) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            conn.send(self._error("not_in_room", "Join a room first."))
            return
        if room.status != "lobby":
            return
        player.ready = bool(data.get("ready"))
        room.last_activity_mono = time.monotonic()
        self._broadcast_room_state(room)

    def _handle_update_player(self, conn: Connection, data: dict[str, Any]) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            return
        if room.status not in ("lobby", "finished"):
            conn.send(self._error("locked", "Driver setup is locked once the countdown starts."))
            return
        if "car_id" in data:
            player.car_id = get_car(data.get("car_id"))["id"]
        if "color" in data:
            player.color = get_color(data.get("color"))["id"]
        if "name" in data:
            proposed = normalize_name(data.get("name"), fallback=player.name)
            if proposed.casefold() != player.name.casefold():
                if any(p.name.casefold() == proposed.casefold() and p.player_id != player.player_id for p in room.players.values()):
                    conn.send(self._error("name_taken", "That driver name is already in this room."))
                else:
                    player.name = proposed
        room.last_activity_mono = time.monotonic()
        self._broadcast_room_state(room)

    def _handle_set_config(self, conn: Connection, data: dict[str, Any]) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            conn.send(self._error("not_in_room", "Join a room first."))
            return
        if room.host_id != player.player_id:
            conn.send(self._error("host_only", "Only the room host can change track settings."))
            return
        if room.status != "lobby":
            conn.send(self._error("locked", "Track settings are locked during a race."))
            return
        if "track_id" in data:
            room.track_id = get_track(data.get("track_id")).id
        if "laps" in data:
            room.laps = self._clamp_laps(data.get("laps"))
        room.last_activity_mono = time.monotonic()
        self._broadcast_room_state(room)

    def _handle_start_race(self, conn: Connection) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            conn.send(self._error("not_in_room", "Join a room first."))
            return
        if room.host_id != player.player_id:
            conn.send(self._error("host_only", "Only the host can start the race."))
            return
        if room.status != "lobby":
            conn.send(self._error("invalid_state", "The race is not in the lobby."))
            return
        if room.mode != "multi":
            return
        connected = room.human_players(connected_only=True)
        if len(connected) < MIN_MULTIPLAYER_HUMANS:
            conn.send(self._error("need_players", "At least 2 drivers are needed to start a multiplayer race. Share your invite link!"))
            return
        if any(not p.ready for p in connected):
            conn.send(self._error("not_ready", "All connected drivers must be ready before the race can start."))
            return
        self._begin_countdown(room, time.monotonic())

    async def _handle_kick_player(self, conn: Connection, data: dict[str, Any]) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            return
        if room.host_id != player.player_id:
            conn.send(self._error("host_only", "Only the host can remove drivers."))
            return
        if room.status != "lobby":
            conn.send(self._error("locked", "Drivers can only be removed in the lobby."))
            return
        target_id = str(data.get("player_id", ""))
        target = room.players.get(target_id)
        if target is None or target.is_bot or target.player_id == player.player_id:
            return
        if target.conn is not None:
            target.conn.send({"t": "kicked", "message": "You were removed from the room by the host."})
            target.conn.room = None
            target.conn.player = None
        self._remove_player(room, target, now=time.monotonic())
        if room.code in self.rooms:
            self._broadcast_room_state(room)

    def _results_payload(self, room: Room, saved: bool = True) -> dict[str, Any]:
        return {
            "t": "results",
            "results": room.last_results or [],
            "race_id": room.race_id,
            "saved": saved,
            "room_code": room.code,
            "track_id": room.track_id,
            "laps": room.laps,
            "mode": room.mode,
            "reason": room.last_finish_reason,
            "server_time": now_ms(),
        }

    def _handle_request_state(self, conn: Connection) -> None:
        room = conn.room
        if room is None:
            return
        self._send_room_state(room, conn)
        if room.status == "racing" and room.race is not None:
            conn.send(room.race.snapshot_payload())
        if room.status == "finished" and room.last_results is not None:
            conn.send(self._results_payload(room, saved=room.race_id is not None))

    # ------------------------------------------------------------------
    # Race setup / state transitions
    # ------------------------------------------------------------------
    def _build_race(self, room: Room) -> Race:
        seeds: list[dict[str, Any]] = []
        for p in sorted(room.players.values(), key=lambda x: x.slot):
            if p.is_bot:
                if room.mode != "solo":
                    continue
                profile = getattr(p, "bot_profile", None) or {"skill": 0.96, "nitro_bias": 0.85, "line_phase": p.slot * 0.9}
                seeds.append(
                    {
                        "player_id": p.player_id,
                        "slot": p.slot,
                        "name": p.name,
                        "car_id": p.car_id,
                        "color": p.color,
                        "is_bot": True,
                        "bot_profile": profile,
                        "ai_seed": p.slot * 1009 + len(profile.get("name", "")) * 7,
                    }
                )
            elif p.conn is not None and p.connected:
                seeds.append(
                    {
                        "player_id": p.player_id,
                        "slot": p.slot,
                        "name": p.name,
                        "car_id": p.car_id,
                        "color": p.color,
                        "is_bot": False,
                    }
                )
        return Race(RaceConfig(track_id=room.track_id, laps=room.laps), seeds)

    def _begin_countdown(self, room: Room, now: float) -> None:
        # Drivers who let their reconnect grace expire are not carried into a
        # new race; this also frees their lobby slot for a replacement.
        for p in list(room.players.values()):
            if not p.is_bot and p.conn is None:
                self._remove_player(room, p, now=now)
        if room.closed or room.code not in self.rooms:
            return
        room.race = self._build_race(room)
        if not room.race.racers:
            room.race = None
            return
        room.status = "countdown"
        room.countdown_start_mono = now
        room.countdown_start_epoch_ms = now_ms()
        room.countdown_duration_ms = int(COUNTDOWN_SECONDS * 1000)
        room.race_started_iso = None
        room.race_id = None
        room.last_results = None
        room.last_finish_reason = None
        room.sim_accumulator = 0.0
        room.last_snapshot_mono = 0.0
        room.pending_events.clear()
        room.end_deadline_mono = None
        room.finish_window_deadline_mono = None
        for p in room.players.values():
            if not p.is_bot:
                p.ready = True
        room.last_activity_mono = now
        self._broadcast_room_state(room)

    def _start_race(self, room: Room, now: float) -> None:
        if room.race is None:
            return
        room.status = "racing"
        room.sim_accumulator = 0.0
        room.last_snapshot_mono = 0.0
        room.end_deadline_mono = None
        room.finish_window_deadline_mono = None
        from database.db import utc_now_iso

        room.race_started_iso = utc_now_iso()
        room.pending_events.clear()
        for racer in room.race.racers.values():
            if not racer.is_bot:
                racer.input = RaceInput()
        self._broadcast(room, {"t": "race_started", "server_time": now_ms()})
        self._broadcast_room_state(room)
        self._broadcast_snapshot(room)

    def _finish_race(self, room: Room, now: float, reason: str) -> None:
        if room.status != "racing" or room.race is None:
            return
        room.status = "finished"
        room.last_finish_reason = reason
        results = room.race.results()
        saved = False
        race_id: int | None = None
        try:
            race_id = self.db.save_race(
                room_code=room.code,
                mode=room.mode,
                track_id=room.track_id,
                laps=room.laps,
                started_at=room.race_started_iso,
                results=results,
            )
            saved = True
        except Exception:
            logger.exception("Could not persist race result for room %s", room.code)
        room.last_results = results
        room.race_id = race_id
        room.end_deadline_mono = None
        room.finish_window_deadline_mono = None
        for p in room.players.values():
            if not p.is_bot and p.conn is None:
                p.disconnect_deadline = now + FINISHED_RECONNECT_GRACE
        self._ensure_host(room)
        self._broadcast_room_state(room)
        self._broadcast(room, self._results_payload(room, saved=saved))

    def _handle_race_again(self, conn: Connection) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            return
        if room.status != "finished":
            conn.send(self._error("invalid_state", "Race Again is available on the results screen."))
            return
        if room.host_id != player.player_id:
            conn.send(self._error("host_only", "Only the host can restart the race."))
            return
        if room.mode == "multi" and len(room.human_players(connected_only=True)) < MIN_MULTIPLAYER_HUMANS:
            conn.send(self._error("need_players", "Invite at least one more driver from the lobby before restarting."))
            return
        self._begin_countdown(room, time.monotonic())

    def _handle_return_to_lobby(self, conn: Connection) -> None:
        room, player = conn.room, conn.player
        if room is None or player is None:
            return
        if room.host_id != player.player_id:
            conn.send(self._error("host_only", "Only the host can return the room to the lobby."))
            return
        if room.status != "finished":
            conn.send(self._error("invalid_state", "The race is not finished."))
            return
        if room.mode == "solo":
            conn.send(self._error("invalid_state", "Practice rooms do not have a lobby."))
            return
        room.status = "lobby"
        room.race = None
        room.last_results = None
        room.race_id = None
        room.last_finish_reason = None
        room.end_deadline_mono = None
        room.finish_window_deadline_mono = None
        # Remove any bots and drivers who never reconnected while results were up.
        for p in list(room.players.values()):
            if p.is_bot or (conn is not None and p.conn is None):
                self._remove_player(room, p, now=time.monotonic())
        if room.code not in self.rooms:
            return
        for p in room.human_players(connected_only=True):
            p.ready = False
        room.last_activity_mono = time.monotonic()
        self._broadcast_room_state(room)

    async def _leave_room(self, conn: Connection, notify: bool = True) -> None:
        room = conn.room
        player = conn.player
        if room is None or player is None:
            if notify:
                conn.send({"t": "left"})
            return
        conn.room = None
        conn.player = None
        if player.conn is conn:
            player.conn = None
        player.connected = False
        room.last_activity_mono = time.monotonic()
        self._remove_player(room, player, now=time.monotonic())
        if notify:
            # Acknowledge after cleanup so clients can immediately create again.
            conn.send({"t": "left"})
        if room.code in self.rooms and not room.closed:
            self._broadcast_room_state(room)

    def _remove_player(self, room: Room, player: Player, now: float) -> None:
        room.players.pop(player.player_id, None)
        if player.token and self.tokens.get(player.token) == (room.code, player.player_id):
            self.tokens.pop(player.token, None)
        if player.conn is not None:
            old = player.conn
            old.room = None
            old.player = None
            player.conn = None
        player.connected = False
        if room.race is not None and room.status in ("countdown", "racing"):
            room.race.retire(player.player_id)
        if room.host_id == player.player_id:
            room.host_id = None
        humans = room.human_players()
        if not humans:
            self._destroy_room(room, notify=True)
            return
        self._ensure_host(room)

    def _destroy_room(self, room: Room, notify: bool = False) -> None:
        if room.closed:
            return
        room.closed = True
        self.rooms.pop(room.code, None)
        for p in room.players.values():
            if p.token and self.tokens.get(p.token) == (room.code, p.player_id):
                self.tokens.pop(p.token, None)
            if p.conn is not None:
                if notify:
                    p.conn.send(self._error("room_closed", "The room has been closed."))
                p.conn.room = None
                p.conn.player = None
                p.conn = None
        task = room.task
        if task is not None and task is not asyncio.current_task() and not task.done():
            task.cancel()

    # ==================================================================
    # Room loop
    # ==================================================================
    def _start_room_loop(self, room: Room) -> None:
        room.task = asyncio.create_task(self._room_loop(room), name=f"vr-room-{room.code}")

    async def _room_loop(self, room: Room) -> None:
        loop = asyncio.get_running_loop()
        last = loop.time()
        try:
            while not room.closed and self.rooms.get(room.code) is room and not self._closing:
                now = loop.time()
                dt = min(0.1, max(0.0, now - last))
                last = now
                self._tick_room(room, now, dt)
                await asyncio.sleep(0.006)
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("Room loop crashed for %s", room.code)
            self._destroy_room(room, notify=True)

    def _tick_room(self, room: Room, now: float, dt: float) -> None:
        if room.closed:
            return

        # --- Expire disconnected seats past their grace window ------------
        expired = [
            p
            for p in list(room.players.values())
            if not p.is_bot and p.conn is None and p.disconnect_deadline is not None and now >= p.disconnect_deadline
        ]
        changed = False
        for p in expired:
            if room.closed:
                return
            was_racing = room.status in ("countdown", "racing")
            self._remove_player(room, p, now)
            changed = True
            if room.closed:
                return
            if was_racing and room.race is not None:
                room.race.retire(p.player_id)
        if changed and room.code in self.rooms:
            self._broadcast_room_state(room)

        if now - room.created_mono > ROOM_MAX_AGE:
            self._destroy_room(room, notify=True)
            return

        if room.status == "lobby":
            if now - room.last_activity_mono > ROOM_IDLE_TIMEOUT:
                self._destroy_room(room, notify=True)
            return

        if room.status == "countdown":
            if room.countdown_start_mono is not None and now - room.countdown_start_mono >= COUNTDOWN_SECONDS:
                self._start_race(room, now)
            return

        if room.status != "racing" or room.race is None:
            return

        # --- Fixed-timestep authoritative simulation ----------------------
        room.sim_accumulator += dt
        steps = 0
        while room.sim_accumulator >= SIM_DT and steps < 6 and room.status == "racing":
            events = room.race.step(SIM_DT)
            for slot, ev in events:
                room.pending_events.append([slot, ev])
            room.sim_accumulator -= SIM_DT
            steps += 1
        if steps >= 6:
            room.sim_accumulator = 0.0

        # --- End conditions -----------------------------------------------
        if self._evaluate_race_end(room, now):
            self._finish_race(room, now, room.last_finish_reason or "finished")
            return

        # --- Broadcast snapshot + queued events at ~30 Hz -----------------
        if now - room.last_snapshot_mono >= SNAPSHOT_INTERVAL:
            room.last_snapshot_mono = now
            self._broadcast_snapshot(room)

    def _evaluate_race_end(self, room: Room, now: float) -> bool:
        race = room.race
        if race is None:
            return True
        if race.expired():
            room.last_finish_reason = "time_up"
            return True
        humans = race.human_players()  # non-retired human racers
        if not humans:
            room.last_finish_reason = "no_drivers"
            return True
        connected = [r for r in humans if r.connected]
        if room.mode == "solo":
            human = humans[0]
            if human.state.finished:
                if room.end_deadline_mono is None:
                    room.end_deadline_mono = now + FINISH_GRACE_SECONDS
                    room.last_finish_reason = "finished"
                if now >= room.end_deadline_mono:
                    return True
            elif race.finished:
                room.last_finish_reason = "finished"
                return True
            return False

        # Multiplayer
        if connected and all(r.state.finished for r in connected):
            if room.end_deadline_mono is None:
                room.end_deadline_mono = now + 0.65
                room.last_finish_reason = "finished"
            if now >= room.end_deadline_mono:
                return True
            return False
        if race.finished:
            room.last_finish_reason = "finished"
            return True
        if connected:
            if room.finish_window_deadline_mono is None and any(r.state.finished for r in connected):
                room.finish_window_deadline_mono = now + FINISH_WINDOW_SECONDS
                self._broadcast(
                    room,
                    {
                        "t": "finish_window",
                        "seconds": FINISH_WINDOW_SECONDS,
                        "until_ms": now_ms() + FINISH_WINDOW_SECONDS * 1000.0,
                    },
                )
            if room.finish_window_deadline_mono is not None and now >= room.finish_window_deadline_mono:
                room.last_finish_reason = "finish_window"
                return True
        return False

    # ==================================================================
    # Outbound snapshots/state
    # ==================================================================
    @staticmethod
    def _collect_texts(room: Room) -> list[Connection]:
        return [p.conn for p in room.players.values() if not p.is_bot and p.conn is not None and not p.conn.closed]

    def _broadcast(self, room: Room, payload: dict[str, Any]) -> None:
        text = _json(payload)
        for c in self._collect_texts(room):
            c.send(text)

    def _broadcast_snapshot(self, room: Room) -> None:
        if room.race is None:
            return
        self._broadcast(room, room.race.snapshot_payload(now_ms()))
        if room.pending_events:
            self._broadcast(room, {"t": "ev", "e": room.pending_events})
            room.pending_events = []

    def _room_state_payload(self, room: Room) -> dict[str, Any]:
        countdown = None
        if room.status == "countdown" and room.countdown_start_epoch_ms is not None:
            countdown = {
                "start_ms": round(room.countdown_start_epoch_ms, 1),
                "duration_ms": room.countdown_duration_ms,
            }
        return {
            "t": "room_state",
            "room": {
                "code": room.code,
                "mode": room.mode,
                "host_id": room.host_id,
                "status": room.status,
                "track_id": room.track_id,
                "laps": room.laps,
                "max_players": MAX_RACERS,
                "invite_link": room.invite_link(),
                "countdown": countdown,
                "race_id": room.race_id,
            },
            "players": [room.players[k].public(room) for k in sorted(room.players, key=lambda pid: room.players[pid].slot)],
            "server_time": now_ms(),
        }

    def _send_room_state(self, room: Room, conn: Connection) -> None:
        conn.send(self._room_state_payload(room))

    def _broadcast_room_state(self, room: Room) -> None:
        if room.closed or room.code not in self.rooms:
            return
        self._broadcast(room, self._room_state_payload(room))

    # ==================================================================
    # Introspection & shutdown
    # ==================================================================
    def stats(self) -> dict[str, int]:
        active_players = sum(
            1
            for room in self.rooms.values()
            for p in room.players.values()
            if not p.is_bot and p.conn is not None
        )
        racing_rooms = sum(1 for room in self.rooms.values() if room.status in ("countdown", "racing"))
        return {"rooms": len(self.rooms), "online_players": active_players, "active_races": racing_rooms}

    async def shutdown(self) -> None:
        self._closing = True
        tasks: list[asyncio.Task[None]] = []
        for room in list(self.rooms.values()):
            room.closed = True
            if room.task is not None and not room.task.done():
                tasks.append(room.task)
            for p in room.players.values():
                if p.conn is not None:
                    p.conn.stop()
        for conn in list(self.connections.values()):
            conn.stop()
            if conn.sender_task is not None:
                tasks.append(conn.sender_task)
        for task in tasks:
            if task is not asyncio.current_task() and not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.rooms.clear()
        self.tokens.clear()
        self.connections.clear()
