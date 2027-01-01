"""Game engine tests: catalogs, track geometry, physics, AI and race rules."""

from __future__ import annotations

import math

import pytest

from game_engine.ai import AIDriver, pick_bot_roster
from game_engine.cars import CAR_CATALOG, COLOR_CATALOG, get_car, get_color
from game_engine.physics import (
    NITRO_CAPACITY,
    RaceInput,
    initial_car_state,
    step_car,
)
from game_engine.race import Race, RaceConfig
from game_engine.tracks import DEFAULT_TRACK_ID, ROAD_HALF, TRACK_CATALOG, get_track

DT = 1.0 / 60.0


# ---------------------------------------------------------------------------
# Catalogs & geometry
# ---------------------------------------------------------------------------


def test_car_and_color_catalog_is_complete():
    assert len(CAR_CATALOG) == 6
    ids = [c["id"] for c in CAR_CATALOG]
    assert len(set(ids)) == 6
    for car in CAR_CATALOG:
        assert car["style"] in {"gt", "muscle", "hyper", "ev"}
        assert car["max_speed"] > 100
        assert car["acceleration"] > 100
        assert car["handling"] > 0.5
        assert get_car(car["id"])["id"] == car["id"]
    # Unknown ids fall back to a real car instead of raising.
    assert get_car("definitely-not-a-car")["id"] in ids
    assert len(COLOR_CATALOG) >= 6
    for color in COLOR_CATALOG:
        assert color["hex"].startswith("#") and len(color["hex"]) in (4, 7)
    assert get_color("not-a-color")["id"] in {c["id"] for c in COLOR_CATALOG}


def test_track_catalog_geometry_is_consistent():
    assert set(TRACK_CATALOG) == {"neon-harbor", "sunset-canyon", "midnight-circuit"}
    assert DEFAULT_TRACK_ID in TRACK_CATALOG
    for track in TRACK_CATALOG.values():
        assert len(track.points) > 100
        width, height = track.world
        for x, y in track.points:
            assert 0 <= x <= width and 0 <= y <= height
        assert track.length > 2000
        assert len(track.curvature) == len(track.points)

        for progress in (0.02, 0.17, 0.5, 0.83, 0.97):
            px, py, _angle = track.point_at(progress, lateral=10.0)
            projection = track.project(px, py)
            assert projection.distance == pytest.approx(10.0, abs=1.5)
            assert abs(projection.progress - progress) < 0.02

        assert track.sector_at(0.0) == 0
        assert track.sector_at(0.999) == 11
        public = track.to_public_dict()
        for key in (
            "id",
            "name",
            "tagline",
            "location",
            "theme",
            "difficulty",
            "world",
            "road_half",
            "wall_half",
            "length_px",
            "length_km",
            "points",
            "curvature",
        ):
            assert key in public
        assert len(public["points"]) == len(track.points)


# ---------------------------------------------------------------------------
# Physics
# ---------------------------------------------------------------------------


def test_throttle_brake_and_steering_change_the_car():
    track = get_track("neon-harbor")
    car = get_car("vortex-gt")
    state = initial_car_state(car["id"], 0, track, 1)
    start = (state.x, state.y)

    for _ in range(60):
        step_car(state, RaceInput(throttle=True), car, DT, track, 0.0)
    assert state.speed > 180  # one second of throttle from a standing start
    assert (state.x, state.y) != start
    assert state.nitro == pytest.approx(NITRO_CAPACITY)

    speed_before = state.speed
    for _ in range(10):
        step_car(state, RaceInput(brake=True), car, DT, track, 0.0)
    assert state.speed < speed_before - 40

    angle_before = state.angle
    for _ in range(20):
        step_car(state, RaceInput(throttle=True, right=True), car, DT, track, 0.0)
    assert state.angle != pytest.approx(angle_before)
    assert state.angle > angle_before  # right steer rotates the heading


def test_nitro_boosts_top_speed_and_drains_the_tank():
    track = get_track("neon-harbor")
    car = get_car("nova-ev")
    state = initial_car_state(car["id"], 0, track, 1)

    # A tiny steering controller keeps the test car on the road while we
    # compare normal top speed with boosted top speed on the same stretch.
    def inputs(state, nitro=False):  # type: ignore[no-untyped-def]
        projection = track.project(state.x, state.y, hint=state.seg_hint)
        ahead_x, ahead_y, _ = track.point_at((projection.progress + 0.012) % 1.0)
        desired = math.atan2(ahead_y - state.y, ahead_x - state.x)
        diff = math.atan2(math.sin(desired - state.angle), math.cos(desired - state.angle))
        return RaceInput(throttle=True, left=diff < -0.04, right=diff > 0.04, nitro=nitro)

    for _ in range(40):  # spin up to normal top speed
        step_car(state, inputs(state), car, DT, track, 0.0)
    normal_speed = state.speed
    assert state.nitro == pytest.approx(NITRO_CAPACITY)
    assert not state.offroad

    events: list[str] = []
    for _ in range(45):
        _proj, step_events = step_car(state, inputs(state, nitro=True), car, DT, track, 0.0)
        events.extend(step_events)
    assert "nitro" in events  # boost-start event emitted once
    assert state.nitro < NITRO_CAPACITY - 10
    assert state.speed > normal_speed


def test_offroad_caps_speed_and_walls_scrape_and_clamp():
    track = get_track("neon-harbor")
    car = get_car("vortex-gt")

    # --- Off-road: grass caps the top speed at 56% of the car's maximum ----
    state = initial_car_state(car["id"], 0, track, 1)
    x, y, _angle = track.point_at(0.3, lateral=ROAD_HALF + 10.0)
    state.x, state.y = x, y
    state.speed = 250.0
    state.seg_hint = int(0.3 * len(track.points))
    for _ in range(60):
        # Keep the car pinned in the grass to isolate the off-road speed cap.
        x, y, _ = track.point_at(0.3, lateral=ROAD_HALF + 10.0)
        state.x, state.y = x, y
        step_car(state, RaceInput(throttle=True), car, DT, track, 0.0)
        assert state.offroad
    assert state.speed <= car["max_speed"] * 0.56 + 1.0

    # --- Walls: driving into the barrier emits a hit event and clamps ------
    state = initial_car_state(car["id"], 0, track, 1)
    proj = track.project(*track.point_at(0.3, lateral=0.0)[:2])
    state.x = proj.px + proj.nx * 80.0
    state.y = proj.py + proj.ny * 80.0
    state.angle = proj.tangent_angle + 1.5708  # steer straight at the outer wall
    state.speed = 300.0
    state.seg_hint = proj.segment
    events: list[str] = []
    for _ in range(30):
        _proj, step_events = step_car(state, RaceInput(throttle=True), car, DT, track, 0.0)
        events.extend(step_events)
    assert "wall" in events
    final = track.project(state.x, state.y, hint=state.seg_hint)
    assert final.distance <= 96.5  # WALL_HALF (109) - 13 px car radius (+ rounding)
    assert state.speed < 300.0


# ---------------------------------------------------------------------------
# Race simulation
# ---------------------------------------------------------------------------


def _bot_seeds(count: int, seed: int = 11) -> list[dict]:
    roster = pick_bot_roster(count, seed=seed)
    return [
        {
            "player_id": f"bot-{idx}",
            "slot": idx,
            "name": bot["name"],
            "car_id": bot["car_id"],
            "color": bot["color"],
            "is_bot": True,
            "bot_profile": bot,
            "ai_seed": 101 + idx * 13,
        }
        for idx, bot in enumerate(roster)
    ]


@pytest.mark.parametrize("track_id", list(TRACK_CATALOG))
def test_ai_pack_finishes_a_one_lap_race_on_every_track(track_id):
    race = Race(RaceConfig(track_id=track_id, laps=1), _bot_seeds(6))
    events: list[tuple[int, str]] = []
    for _ in range(int(80.0 / DT)):
        events.extend(race.step(DT))
        if race.finished:
            break

    assert race.finished, f"bots did not finish {track_id} within 80 simulated seconds"
    assert len(race.finish_order) == 6
    results = race.results()
    assert [r["position"] for r in results] == [1, 2, 3, 4, 5, 6]
    assert all(r["finished"] for r in results)
    assert all(r["total_time"] is not None and r["total_time"] > 3.0 for r in results)
    # Finish times are strictly increasing in classification order.
    finish_times = [r["total_time"] for r in results]
    assert finish_times == sorted(finish_times)
    # A one-lap race jumps straight from the grid to the finish event.
    assert sum(1 for _slot, ev in events if ev == "finish") == 6
    assert any(ev in {"nitro", "lap", "wall", "bump"} for _slot, ev in events)
    assert race.elapsed() == pytest.approx(race.time, abs=0.01)


def test_human_racer_using_inputs_can_complete_laps():
    track = get_track("neon-harbor")
    race = Race(
        RaceConfig(track_id="neon-harbor", laps=1),
        [{"player_id": "p1", "slot": 0, "name": "Human", "car_id": "kestrel-x", "color": "cryo", "is_bot": False}],
    )
    racer = race.racer("p1")
    assert racer is not None and not racer.is_bot
    brain = AIDriver({"skill": 0.97, "nitro_bias": 0.8, "line_phase": 0.4}, seed=5)

    lap_events = 0
    finish_events = 0
    for _ in range(int(60.0 / DT)):
        controls = brain.compute(racer.state, racer.car, track, DT, race.racers)
        race.set_input("p1", controls)
        for _slot, ev in race.step(DT):
            lap_events += ev == "lap"
            finish_events += ev == "finish"
        if race.finished:
            break

    assert racer.state.finished and race.finished
    assert racer.state.lap == 2  # 1 lap race: lap counter ticks past the race distance
    assert racer.state.best_lap is not None and 4.0 < racer.state.best_lap < 40.0
    assert lap_events == 0 and finish_events == 1


def test_reversing_over_the_line_does_not_count_a_lap():
    track = get_track("neon-harbor")
    race = Race(
        RaceConfig(track_id="neon-harbor", laps=1),
        [{"player_id": "p1", "slot": 0, "name": "Cheater", "car_id": "vortex-gt", "color": "cryo", "is_bot": False}],
    )
    racer = race.racer("p1")
    for _ in range(120):
        race.set_input("p1", RaceInput(brake=True))  # reverse from the grid
        race.step(DT)
    st = racer.state
    assert st.speed < 0
    assert st.lap == 1 and not st.finished
    assert st.next_cp == 1  # never validated sector 0 in the forward direction


def test_car_to_car_collision_separates_and_emits_bump():
    track = get_track("neon-harbor")
    race = Race(
        RaceConfig(track_id="neon-harbor", laps=1),
        [
            {"player_id": "a", "slot": 0, "name": "A", "car_id": "vortex-gt", "color": "cryo", "is_bot": False},
            {"player_id": "b", "slot": 1, "name": "B", "car_id": "vortex-gt", "color": "violet", "is_bot": False},
        ],
    )
    a = race.racer("a").state
    b = race.racer("b").state
    x, y, angle = track.point_at(0.3, lateral=0.0)
    a.x, a.y, a.angle = x, y, angle
    b.x, b.y, b.angle = x, y, angle
    a.seg_hint = b.seg_hint = int(0.3 * len(track.points))

    events = race.step(DT)
    assert (0, "bump") in events and (1, "bump") in events
    distance = math.hypot(b.x - a.x, b.y - a.y)
    assert distance >= 29.0  # pushed apart from a 30 px collision diameter


def test_time_limit_expires_and_marks_non_finishers():
    race = Race(
        RaceConfig(track_id="neon-harbor", laps=1),
        [{"player_id": "p1", "slot": 0, "name": "Idle", "car_id": "vortex-gt", "color": "cryo", "is_bot": False}],
    )
    race.time_limit = 0.5
    for _ in range(40):
        race.step(DT)
    assert race.expired()
    assert not race.finished  # the idle human never crosses the line
    results = race.results()
    assert len(results) == 1
    assert results[0]["finished"] is False
    assert results[0]["total_time"] is None
    assert results[0]["laps_completed"] == 0


def test_snapshot_payload_is_compact_and_complete():
    race = Race(RaceConfig(track_id="neon-harbor", laps=2), _bot_seeds(6))
    for _ in range(30):
        race.step(DT)
    snap = race.snapshot_payload(ts_ms=123456.5)
    assert snap["t"] == "s"
    assert snap["ts"] == 123456.5
    assert snap["rt"] > 0
    assert snap["n"] == 6 and snap["f"] == 0
    assert len(snap["c"]) == 6
    first = snap["c"][0]
    # [slot, x, y, angle, speed, lap, nitro, position, flags, last_lap, best_lap]
    assert len(first) == 11
    assert first[0] == 0
    assert first[4] > 0  # bots have pulled away from the grid
