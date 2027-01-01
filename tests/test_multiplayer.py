"""WebSocket integration tests against the real FastAPI app + RoomManager.

Rooms run in real time; ``tests.conftest`` shortens the countdown and finish
grace windows so the full lobby -> countdown -> race -> results -> rematch cycle
finishes in a couple of seconds. To complete laps deterministically without
waiting for a full race distance, the tests place the authoritative car state
just before the finish line (via ``manager.rooms[code].race``) and let the real
server physics/checkpoint code cross it.
"""

from __future__ import annotations

import json
import time

import anyio
import pytest

from backend.config import MAX_HUMANS

# Per-message receive timeout: a missing broadcast fails fast with a clear
# error instead of hanging the whole test session.
RECV_TIMEOUT = 8.0


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _recv_json(ws, timeout: float = RECV_TIMEOUT):
    """``WebSocketTestSession.receive_json`` with a timeout."""

    async def _receive():
        with anyio.fail_after(timeout):
            return await ws._send_rx.receive()

    try:
        message = ws.portal.call(_receive)
    except TimeoutError as exc:  # anyio.fail_after raises the builtin TimeoutError
        raise AssertionError(f"No WebSocket message arrived within {timeout}s") from exc
    if message.get("type") == "websocket.close":
        raise AssertionError(f"Server closed the WebSocket: {message}")
    text = message.get("text")
    if text is None:
        raise AssertionError(f"Expected a text frame, got {message.get('type')!r}")
    return json.loads(text)


def recv_until(ws, predicate, limit: int = 2000, timeout: float = RECV_TIMEOUT):
    """Read messages until ``predicate(msg)`` is true."""
    last = None
    for _ in range(limit):
        msg = _recv_json(ws, timeout)
        if predicate(msg):
            return msg
        last = msg
    raise AssertionError(f"Expected message was never received (last message: {last!r})")


def room_state(ws, **filters):
    def predicate(msg):
        if msg.get("t") != "room_state":
            return False
        room = msg.get("room") or {}
        return all(room.get(key) == value for key, value in filters.items())

    return recv_until(ws, predicate)


def wait_until(predicate, timeout: float = 6.0, interval: float = 0.02) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(interval)
    raise AssertionError("Condition was not met before the timeout")


def teleport_to_finish_line(room, player_id: str, lateral: float = 0.0) -> None:
    """Place a racer one sector-0 crossing away from completing the last lap."""
    race = room.race
    assert race is not None
    racer = race.racers[player_id]
    state = racer.state
    x, y, angle = race.track.point_at(0.996, lateral=lateral)
    state.x, state.y, state.angle = x, y, angle
    state.speed = 330.0
    state.lap = race.laps
    state.next_cp = 0
    state.finished = False
    state.finish_time = None
    state.seg_hint = int(0.996 * len(race.track.points)) % len(race.track.points)


# ---------------------------------------------------------------------------
# Full multiplayer lifecycle
# ---------------------------------------------------------------------------


def test_multiplayer_lifecycle_from_lobby_to_rematch(client, manager, game_db):
    with client.websocket_connect("/ws") as host:
        hw = host.receive_json()
        assert hw["t"] == "welcome" and hw["resumed"] is False
        assert len(hw["player_id"]) >= 8 and len(hw["token"]) >= 16

        # ---- Create room ---------------------------------------------------
        host.send_json({"type": "create_room", "name": "HostAce", "car_id": "vortex-gt", "color": "cryo"})
        created = room_state(host, mode="multi", status="lobby")
        code = created["room"]["code"]
        assert len(code) == 6 and code.isalnum()

        assert created["room"]["host_id"] == hw["player_id"]
        assert created["room"]["laps"] == 3  # default
        assert [p["name"] for p in created["players"]] == ["HostAce"]
        assert created["players"][0]["is_host"] is True and created["players"][0]["ready"] is False
        assert created["room"]["invite_link"].endswith(f"/?room={code}")

        # Cannot start with a single driver.
        host.send_json({"type": "start_race"})
        err = recv_until(host, lambda m: m.get("t") == "error")
        assert err["code"] == "need_players"

        with client.websocket_connect("/ws") as guest:
            gw = guest.receive_json()
            assert gw["t"] == "welcome" and gw["resumed"] is False
            assert gw["player_id"] != hw["player_id"]

            # ---- Validation errors -----------------------------------------
            guest.send_json({"type": "join_room", "code": "ZZZZZZ", "name": "GuestRider"})
            err = recv_until(guest, lambda m: m.get("t") == "error")
            assert err["code"] == "room_not_found"

            guest.send_json({"type": "join_room", "code": code.lower(), "name": "hostace"})
            err = recv_until(guest, lambda m: m.get("t") == "error")
            assert err["code"] == "name_taken"

            guest.send_json({"type": "start_race"})
            err = recv_until(guest, lambda m: m.get("t") == "error")
            assert err["code"] == "not_in_room"

            # ---- Join ------------------------------------------------------
            guest.send_json(
                {"type": "join_room", "code": code.lower(), "name": "GuestRider", "car_id": "blaze-r", "color": "inferno"}
            )
            gs = room_state(guest, status="lobby")
            assert [p["name"] for p in gs["players"]] == ["HostAce", "GuestRider"]
            assert gs["players"][1]["slot"] == 1 and gs["players"][1]["car_id"] == "blaze-r"
            assert gs["players"][1]["is_host"] is False
            hs = room_state(host, status="lobby")
            assert len(hs["players"]) == 2 and hs["players"][1]["name"] == "GuestRider"

            # ---- Permissions & readiness -----------------------------------
            guest.send_json({"type": "start_race"})
            err = recv_until(guest, lambda m: m.get("t") == "error")
            assert err["code"] == "host_only"

            guest.send_json({"type": "set_config", "track_id": "midnight-circuit"})
            err = recv_until(guest, lambda m: m.get("t") == "error")
            assert err["code"] == "host_only"

            host.send_json({"type": "start_race"})
            err = recv_until(host, lambda m: m.get("t") == "error")
            assert err["code"] == "not_ready"

            # Host configures a short 1-lap race; both clients see the change.
            host.send_json({"type": "set_config", "track_id": "neon-harbor", "laps": 1})
            hs = room_state(host, laps=1, track_id="neon-harbor")
            recv_until(guest, lambda m: m.get("t") == "room_state" and m["room"]["laps"] == 1)

            host.send_json({"type": "set_ready", "ready": True})
            hs = recv_until(host, lambda m: m.get("t") == "room_state" and m["players"][0]["ready"] is True)
            assert hs["players"][1]["ready"] is False
            guest.send_json({"type": "set_ready", "ready": True})
            # Wait until the host's view shows both drivers ready.
            recv_until(host, lambda m: m.get("t") == "room_state" and all(p["ready"] for p in m["players"]))
            recv_until(guest, lambda m: m.get("t") == "room_state" and all(p["ready"] for p in m["players"]))

            # ---- Start: countdown -> racing --------------------------------
            host.send_json({"type": "start_race"})
            countdown = room_state(host, status="countdown")
            assert countdown["room"]["countdown"]["duration_ms"] == pytest.approx(200, abs=5)
            recv_until(guest, lambda m: m.get("t") == "room_state" and m["room"]["status"] == "countdown")
            recv_until(host, lambda m: m.get("t") == "race_started")
            racing = room_state(host, status="racing")
            assert racing["room"]["host_id"] == hw["player_id"]
            recv_until(guest, lambda m: m.get("t") == "race_started")
            room_state(guest, status="racing")

            room = manager.rooms[code]
            wait_until(lambda: room.status == "racing" and room.race is not None and room.race.time > 0.05)

            # A late third driver is rejected while the race is running.
            with client.websocket_connect("/ws") as late:
                late.receive_json()
                late.send_json({"type": "join_room", "code": code, "name": "LateComer"})
                err = recv_until(late, lambda m: m.get("t") == "error")
                assert err["code"] == "race_in_progress"

            # ---- Authoritative inputs move the car -------------------------
            host.send_json({"type": "input", "up": True, "down": False, "left": False, "right": False, "nitro": False})
            snap = recv_until(
                host,
                lambda m: m.get("t") == "s" and len(m.get("c", [])) == 2 and m["c"][0][4] > 5.0,
                limit=400,
            )
            assert snap["n"] == 2 and len(snap["c"][0]) == 11 and snap["c"][0][0] == 0
            assert snap["c"][1][0] == 1
            # Spoofed fields are ignored: a client cannot teleport itself.
            host.send_json({"type": "input", "up": False, "x": 10, "y": 10, "speed": 9999, "lap": 99})
            host.send_json({"type": "input", "up": False})
        # ---- Guest dropped mid-race ----------------------------------------
        st = recv_until(
            host,
            lambda m: m.get("t") == "room_state"
            and any(p["name"] == "GuestRider" and p["connected"] is False for p in m["players"]),
        )
        assert st["room"]["status"] == "racing"

        # ---- Guest resumes with its reconnection token ---------------------
        with client.websocket_connect(f"/ws?token={gw['token']}") as guest2:
            rw = guest2.receive_json()
            assert rw["t"] == "welcome" and rw["resumed"] is True
            assert rw["player_id"] == gw["player_id"]
            resumed_state = room_state(guest2, status="racing")
            assert any(p["name"] == "GuestRider" and p["connected"] for p in resumed_state["players"])
            resumed_snap = recv_until(guest2, lambda m: m.get("t") == "s" and len(m.get("c", [])) == 2, limit=400)
            assert resumed_snap["c"][1][0] == 1
            recv_until(
                host,
                lambda m: m.get("t") == "room_state"
                and any(p["name"] == "GuestRider" and p["connected"] for p in m["players"]),
            )
            assert room.race.racer(gw["player_id"]).connected is True

            # ---- Host finishes first -> finish window opens ----------------
            wait_until(lambda: room.status == "racing" and room.race is not None)
            teleport_to_finish_line(room, hw["player_id"], lateral=-28.0)
            wait_until(lambda: room.race.racer(hw["player_id"]).state.finished, timeout=4.0)
            window_msg = recv_until(host, lambda m: m.get("t") == "finish_window", limit=600)
            assert window_msg["seconds"] == pytest.approx(1.0)
            ev_msg = recv_until(
                host,
                lambda m: m.get("t") == "ev" and any(e[0] == 0 and e[1] == "finish" for e in m.get("e", [])),
                limit=400,
            )
            assert ev_msg["e"]
            assert room.status == "racing"  # still waiting for the guest

            # ---- Guest finishes -> results on both clients -----------------
            teleport_to_finish_line(room, gw["player_id"], lateral=28.0)
            wait_until(lambda: room.race.racer(gw["player_id"]).state.finished, timeout=4.0)

            host_results = recv_until(host, lambda m: m.get("t") == "results", limit=800)
            guest_results = recv_until(guest2, lambda m: m.get("t") == "results", limit=800)
            for payload in (host_results, guest_results):
                assert payload["saved"] is True
                assert payload["mode"] == "multi" and payload["reason"] == "finished"
                assert payload["room_code"] == code and payload["track_id"] == "neon-harbor"
                assert payload["laps"] == 1 and payload["race_id"] >= 1
                assert payload["saved"] is True
                rows = payload["results"]
                assert [r["position"] for r in rows] == [1, 2]
                assert [r["name"] for r in rows] == ["HostAce", "GuestRider"]
                assert all(r["finished"] and r["total_time"] is not None for r in rows)
                assert rows[0]["total_time"] <= rows[1]["total_time"]

            # The room is now in the "finished" state and exposes the race id
            # (the room_state broadcast preceded the results message we consumed).
            assert room.status == "finished"
            assert room.race_id == host_results["race_id"]
            status_msg = manager._room_state_payload(room)
            assert status_msg["room"]["status"] == "finished"
            assert status_msg["room"]["race_id"] == host_results["race_id"]

            # Results were persisted exactly once for this race.
            assert game_db.total_races() == 1
            board = game_db.leaderboard()
            assert {e["player_name"]: e["points"] for e in board} == {"HostAce": 10, "GuestRider": 7}

            # ---- Rematch permissions ---------------------------------------
            guest2.send_json({"type": "race_again"})
            err = recv_until(guest2, lambda m: m.get("t") == "error")
            assert err["code"] == "host_only"
            guest2.send_json({"type": "return_to_lobby"})
            err = recv_until(guest2, lambda m: m.get("t") == "error")
            assert err["code"] == "host_only"

            # ---- Race Again -> countdown -> racing -------------------------
            first_race = room.race
            host.send_json({"type": "race_again"})
            again = room_state(host, status="countdown")
            assert again["room"]["race_id"] is None
            recv_until(guest2, lambda m: m.get("t") == "room_state" and m["room"]["status"] == "countdown")
            recv_until(host, lambda m: m.get("t") == "race_started", limit=800)
            room_state(host, status="racing")
            recv_until(guest2, lambda m: m.get("t") == "race_started", limit=800)
            room_state(guest2, status="racing")
            wait_until(lambda: room.status == "racing" and room.race is not None and room.race is not first_race)

            # Finish race 2 quickly: this time the guest crosses first.
            teleport_to_finish_line(room, gw["player_id"], lateral=28.0)
            wait_until(lambda: room.race.racer(gw["player_id"]).state.finished, timeout=4.0)
            teleport_to_finish_line(room, hw["player_id"], lateral=-28.0)
            wait_until(lambda: room.race.racer(hw["player_id"]).state.finished, timeout=4.0)

            results2 = recv_until(host, lambda m: m.get("t") == "results" and m.get("race_id") != host_results["race_id"], limit=800)
            assert results2["saved"] is True
            assert [r["name"] for r in results2["results"]] == ["GuestRider", "HostAce"]
            recv_until(guest2, lambda m: m.get("t") == "results", limit=800)
            assert game_db.total_races() == 2

            # ---- Host returns everyone to the lobby ------------------------
            host.send_json({"type": "return_to_lobby"})
            lobby = recv_until(
                host,
                lambda m: m.get("t") == "room_state"
                and m["room"]["status"] == "lobby"
                and len(m["players"]) == 2
                and all(p["ready"] is False for p in m["players"]),
            )
            assert lobby["room"]["race_id"] is None
            guest_lobby = recv_until(
                guest2,
                lambda m: m.get("t") == "room_state"
                and m["room"]["status"] == "lobby"
                and len(m["players"]) == 2
                and all(p["ready"] is False for p in m["players"]),
            )
            assert guest_lobby["room"]["host_id"] == hw["player_id"]

            # ---- Host leaves -> guest inherits the room --------------------
            host.send_json({"type": "leave_room"})
            recv_until(host, lambda m: m.get("t") == "left")
            inherited = recv_until(
                guest2,
                lambda m: m.get("t") == "room_state" and m["room"]["host_id"] == gw["player_id"],
            )
            assert len(inherited["players"]) == 1
            assert inherited["players"][0]["is_host"] is True


# ---------------------------------------------------------------------------
# Solo practice with AI bots
# ---------------------------------------------------------------------------


def test_solo_practice_race_with_bots_saves_human_result(client, manager, game_db):
    with client.websocket_connect("/ws") as ws:
        w = ws.receive_json()
        ws.send_json(
            {
                "type": "create_solo",
                "name": "SoloAce",
                "car_id": "nova-ev",
                "color": "acid",
                "track_id": "neon-harbor",
                "laps": 1,
            }
        )
        created = room_state(ws, mode="solo")
        code = created["room"]["code"]
        assert created["room"]["status"] == "countdown"
        assert len(created["players"]) == 1 + 5
        bots = [p for p in created["players"] if p["is_bot"]]
        assert len(bots) == 5 and all(p["ready"] for p in bots)
        assert created["players"][0]["name"] == "SoloAce" and created["players"][0]["is_bot"] is False

        # No lobby exists in solo mode: invitations are not generated.
        assert created["room"]["invite_link"] is None

        # Race begins with all 6 cars in the snapshot.
        snap = recv_until(ws, lambda m: m.get("t") == "s" and len(m.get("c", [])) == 6, limit=800)
        assert snap["n"] == 6 and [row[0] for row in snap["c"]] == [0, 1, 2, 3, 4, 5]

        room = manager.rooms[code]
        wait_until(lambda: room.status == "racing" and room.race is not None)

        # The AI pack is driving on its own: wait until some bot has real speed.
        def bot_moving() -> bool:
            race = room.race
            return race is not None and any(
                r.is_bot and r.state.speed > 40.0 for r in race.racers.values()
            )

        wait_until(bot_moving, timeout=4.0)

        # Human completes the lap -> grace window -> results.
        teleport_to_finish_line(room, w["player_id"], lateral=-20.0)
        wait_until(lambda: room.race.racer(w["player_id"]).state.finished, timeout=4.0)

        results = recv_until(ws, lambda m: m.get("t") == "results", limit=900)
        assert results["saved"] is True and results["mode"] == "solo"
        assert results["reason"] in {"finished", "time_up"}
        rows = results["results"]
        assert len(rows) == 6
        me = next(r for r in rows if r["player_id"] == w["player_id"])
        assert me["finished"] is True and me["position"] == 1
        assert me["total_time"] is not None and me["best_lap"] is not None
        assert sum(1 for r in rows if r["is_bot"]) == 5
        assert game_db.total_races() == 1

        # Only the human (not bots) appears on the leaderboard, with full points.
        board = game_db.leaderboard()
        assert [e["player_name"] for e in board] == ["SoloAce"]
        assert board[0]["points"] == 10 and board[0]["wins"] == 1

        # Solo rooms have no lobby, but Race Again restarts immediately.
        ws.send_json({"type": "return_to_lobby"})
        err = recv_until(ws, lambda m: m.get("t") == "error")
        assert err["code"] == "invalid_state"

        ws.send_json({"type": "race_again"})
        again = room_state(ws, status="countdown")
        assert again["room"]["mode"] == "solo" and len(again["players"]) == 6
        recv_until(ws, lambda m: m.get("t") == "race_started", limit=900)
        room_state(ws, status="racing")


# ---------------------------------------------------------------------------
# Lobby reconnection, kick and host transfer
# ---------------------------------------------------------------------------


def test_lobby_reconnect_with_token_kick_and_host_transfer(client):
    with client.websocket_connect("/ws") as host:
        hw = host.receive_json()
        host.send_json({"type": "create_room", "name": "HostAce"})
        created = room_state(host, mode="multi", status="lobby")
        code = created["room"]["code"]

        with client.websocket_connect("/ws") as guest:
            gw = guest.receive_json()
            guest.send_json({"type": "join_room", "code": code, "name": "GuestRider", "car_id": "kestrel-x"})
            room_state(guest, status="lobby")
            room_state(host, status="lobby")

        # Lobby disconnect keeps the seat warm during the grace window.
        recv_until(
            host,
            lambda m: m.get("t") == "room_state"
            and len(m["players"]) == 2
            and m["players"][1]["connected"] is False,
        )

        # Same token reclaims the same seat.
        with client.websocket_connect(f"/ws?token={gw['token']}") as guest2:
            rw = guest2.receive_json()
            assert rw["t"] == "welcome" and rw["resumed"] is True and rw["player_id"] == gw["player_id"]
            st = room_state(guest2, status="lobby")
            assert [p["name"] for p in st["players"]] == ["HostAce", "GuestRider"]
            assert st["players"][1]["connected"] is True
            recv_until(
                host,
                lambda m: m.get("t") == "room_state"
                and len(m["players"]) == 2
                and m["players"][1]["connected"] is True,
            )

            # Only the host can kick a driver.
            guest2.send_json({"type": "kick_player", "player_id": gw["player_id"]})
            err = recv_until(guest2, lambda m: m.get("t") == "error")
            assert err["code"] == "host_only"

            host.send_json({"type": "kick_player", "player_id": gw["player_id"]})
            kicked = recv_until(guest2, lambda m: m.get("t") == "kicked")
            assert "removed" in kicked["message"].lower()
            recv_until(
                host,
                lambda m: m.get("t") == "room_state"
                and len(m["players"]) == 1
                and m["players"][0]["name"] == "HostAce",
            )

            guest2.send_json({"type": "join_room", "code": code, "name": "GuestRider", "car_id": "kestrel-x"})
            rejoined = room_state(guest2, status="lobby")
            assert [p["name"] for p in rejoined["players"]] == ["HostAce", "GuestRider"]
            recv_until(host, lambda m: m.get("t") == "room_state" and len(m["players"]) == 2)

            # Host leaves -> the remaining driver becomes host.
            host.send_json({"type": "leave_room"})
            recv_until(host, lambda m: m.get("t") == "left")
            inherited = recv_until(
                guest2,
                lambda m: m.get("t") == "room_state" and m["room"]["host_id"] == gw["player_id"],
            )
            assert [p["name"] for p in inherited["players"]] == ["GuestRider"]
            assert inherited["players"][0]["is_host"] is True

            # The new host can now configure the room.
            guest2.send_json({"type": "set_config", "track_id": "sunset-canyon", "laps": 2})
            updated = room_state(guest2, track_id="sunset-canyon", laps=2)
            assert updated["room"]["host_id"] == gw["player_id"]


# ---------------------------------------------------------------------------
# Capacity, sanitisation and fallbacks
# ---------------------------------------------------------------------------


def test_room_capacity_is_eight_humans_and_inputs_are_sanitised(client):
    with client.websocket_connect("/ws") as host:
        host.receive_json()
        host.send_json(
            {"type": "create_room", "name": "  Host<script>  ", "car_id": "not-a-car", "color": "not-a-color"}
        )
        created = room_state(host, mode="multi")
        code = created["room"]["code"]
        host_player = created["players"][0]
        assert host_player["name"] == "Hostscript"  # markup stripped, whitespace trimmed
        assert host_player["car_id"] == "vortex-gt" and host_player["color"] == "cryo"  # safe fallbacks

        import contextlib

        with contextlib.ExitStack() as stack:
            # Seven more humans join -> eight total (the room cap).
            for i in range(1, MAX_HUMANS):
                g = stack.enter_context(client.websocket_connect("/ws"))
                g.receive_json()
                g.send_json({"type": "join_room", "code": code, "name": f"Driver{i}", "car_id": "phantom-s"})
                joined = room_state(g, status="lobby")
                assert any(p["name"] == f"Driver{i}" for p in joined["players"])

            full = recv_until(
                host,
                lambda m: m.get("t") == "room_state" and len(m["players"]) == MAX_HUMANS,
            )
            assert sorted(p["slot"] for p in full["players"]) == list(range(MAX_HUMANS))

            # A ninth driver is refused with a clear error.
            with client.websocket_connect("/ws") as extra:
                extra.receive_json()
                extra.send_json({"type": "join_room", "code": code, "name": "Driver9"})
                err = recv_until(extra, lambda m: m.get("t") == "error")
                assert err["code"] == "room_full"

                # Malformed frames get structured errors instead of crashing.
                extra.send_text("not-json")
                err = recv_until(extra, lambda m: m.get("t") == "error")
                assert err["code"] == "invalid_json"
                extra.send_json([1, 2, 3])
                err = recv_until(extra, lambda m: m.get("t") == "error")
                assert err["code"] == "invalid_message"
                extra.send_json({"no": "type"})
                err = recv_until(extra, lambda m: m.get("t") == "error")
                assert err["code"] == "invalid_message"
                extra.send_json({"type": "launch_missiles"})
                err = recv_until(extra, lambda m: m.get("t") == "error")
                assert err["code"] == "unknown_type"

                # Ping/pong latency probe echoes the client timestamp.
                extra.send_json({"type": "ping", "ts": 1234.5})
                pong = recv_until(extra, lambda m: m.get("t") == "pong")
                assert pong["ct"] == 1234.5 and pong["st"] > 0
