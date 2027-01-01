"""Arcade-simulation car physics.

The physics are intentionally compact, deterministic and fully server-side. A
client can only ever submit a 5-button input frame; positions, speed, nitro and
lap progress are all computed here by the authoritative game loop.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

from .tracks import ROAD_HALF, WALL_HALF, Projection, Track

CAR_COLLISION_RADIUS = 15.0
WALL_LIMIT = WALL_HALF - 13.0
REVERSE_MAX_SPEED = 82.0
NITRO_MIN_SPEED = 18.0
NITRO_CAPACITY = 100.0


@dataclass
class RaceInput:
    throttle: bool = False
    brake: bool = False
    left: bool = False
    right: bool = False
    nitro: bool = False

    @classmethod
    def from_message(cls, data: Any) -> "RaceInput":
        """Whitelist and normalise an untrusted input frame from a client."""
        if not isinstance(data, dict):
            return cls()
        return cls(
            throttle=bool(data.get("up")),
            brake=bool(data.get("down")),
            left=bool(data.get("left")),
            right=bool(data.get("right")),
            nitro=bool(data.get("nitro")),
        )


INPUT_DEFAULT = RaceInput()


@dataclass
class CarState:
    slot: int
    car_id: str
    x: float
    y: float
    angle: float
    speed: float = 0.0
    nitro: float = NITRO_CAPACITY
    lap: int = 1
    next_cp: int = 1
    progress: float = 0.0  # normalised centre-line progress of the car
    race_progress: float = 0.0  # total laps + progress, used for live ranking
    sector: int = 0
    offroad: bool = False
    wrong_way: bool = False
    boosting: bool = False
    finished: bool = False
    finish_time: float | None = None
    position: int = 1
    lap_started_at: float = 0.0
    last_lap: float | None = None
    best_lap: float | None = None
    wall_cooldown: float = 0.0
    bump_cooldown: float = 0.0
    seg_hint: int = 0
    extra: dict[str, Any] = field(default_factory=dict)

    def snapshot(self) -> list[Any]:
        """Compact snapshot array.

        Indices: 0 slot, 1 x, 2 y, 3 angle, 4 speed, 5 lap, 6 nitro,
        7 position, 8 flags, 9 last_lap, 10 best_lap.

        Flags: 1 offroad, 2 boosting, 4 wrong-way, 8 finished.
        """
        flags = (1 if self.offroad else 0) | (2 if self.boosting else 0) | (4 if self.wrong_way else 0) | (8 if self.finished else 0)
        return [
            self.slot,
            round(self.x, 2),
            round(self.y, 2),
            round(self.angle, 4),
            round(self.speed, 2),
            self.lap,
            round(self.nitro, 1),
            self.position,
            flags,
            round(self.last_lap, 3) if self.last_lap is not None else 0,
            round(self.best_lap, 3) if self.best_lap is not None else 0,
        ]


def _angle_difference(a: float, b: float) -> float:
    """Smallest signed difference a - b in (-pi, pi]."""
    return (a - b + math.pi) % (2 * math.pi) - math.pi


def initial_car_state(car_id: str, slot: int, track: Track, laps: int) -> CarState:
    """Create a grid slot just after the start/finish line with a staggered grid."""
    row = slot // 2
    side = -1.0 if slot % 2 == 0 else 1.0
    # Start slightly after the line so completing sectors 1..11 then sector 0
    # is exactly one full validated lap.
    base_progress = 0.012 + row * 0.011
    lateral = side * 24.0
    x, y, angle = track.point_at(base_progress, lateral)
    hint = int((base_progress % 1.0) * len(track.points)) % len(track.points)
    return CarState(
        slot=slot,
        car_id=car_id,
        x=x,
        y=y,
        angle=angle,
        progress=base_progress % 1.0,
        sector=track.sector_at(base_progress),
        seg_hint=hint,
    )


def reset_for_grid(state: CarState, track: Track) -> None:
    """Reset a car in place for a new race while preserving its grid slot."""
    fresh = initial_car_state(state.car_id, state.slot, track, laps=1)
    state.x, state.y, state.angle = fresh.x, fresh.y, fresh.angle
    state.speed = 0.0
    state.nitro = NITRO_CAPACITY
    state.lap = 1
    state.next_cp = 1
    state.progress = fresh.progress
    state.sector = fresh.sector
    state.race_progress = 0.0
    state.offroad = False
    state.wrong_way = False
    state.boosting = False
    state.finished = False
    state.finish_time = None
    state.position = state.slot + 1
    state.lap_started_at = 0.0
    state.last_lap = None
    state.best_lap = None
    state.wall_cooldown = 0.0
    state.bump_cooldown = 0.0
    state.seg_hint = fresh.seg_hint


def step_car(
    state: CarState,
    controls: RaceInput,
    car: dict[str, Any],
    dt: float,
    track: Track,
    race_time: float,
) -> tuple[Projection, list[str]]:
    """Advance a car by dt seconds using server-side arcade physics.

    Returns the final centre-line projection and a list of event names
    ("wall", "nitro", "bump") used for audio/particles on clients.
    """
    events: list[str] = []
    state.wall_cooldown = max(0.0, state.wall_cooldown - dt)
    state.bump_cooldown = max(0.0, state.bump_cooldown - dt)

    max_speed = float(car["max_speed"])
    accel = float(car["acceleration"])
    braking = float(car["braking"])
    handling = float(car["handling"])
    nitro_power = float(car["nitro_power"])

    if state.finished:
        # Finished cars coast safely and no longer receive inputs.
        controls = RaceInput()
        state.boosting = False

    # --- Nitro management -------------------------------------------------
    nitro_requested = controls.nitro and not controls.brake and state.nitro > 0.5 and state.speed > NITRO_MIN_SPEED
    was_boosting = state.boosting
    state.boosting = nitro_requested
    if state.boosting:
        state.nitro = max(0.0, state.nitro - float(car["nitro_drain"]) * dt)
        if not was_boosting:
            events.append("nitro")
    else:
        state.nitro = min(NITRO_CAPACITY, state.nitro + float(car["nitro_regen"]) * dt)

    top_speed = max_speed * (nitro_power if state.boosting else 1.0)
    if state.offroad:
        top_speed = min(top_speed, max_speed * 0.56)

    # --- Longitudinal forces ---------------------------------------------
    if controls.throttle and not state.finished:
        if state.speed < top_speed:
            ratio = max(0.0, state.speed / max(1.0, top_speed))
            # Strong launch, tapering as the car approaches its limit.
            accel_now = accel * (1.0 - 0.68 * ratio * ratio)
            if state.boosting:
                accel_now *= 1.65
            if state.offroad:
                accel_now *= 0.72
            state.speed = min(top_speed, state.speed + accel_now * dt)
        elif state.speed > top_speed:
            state.speed = max(top_speed, state.speed - (420.0 if state.offroad else 150.0) * dt)
    elif controls.brake and not state.finished:
        if state.speed > 0.5:
            state.speed = max(0.0, state.speed - braking * dt)
        else:
            state.speed = max(-REVERSE_MAX_SPEED, state.speed - accel * 0.45 * dt)
    else:
        # Coasting / engine braking.
        drag = 58.0 + 0.32 * abs(state.speed)
        if state.speed > 0:
            state.speed = max(0.0, state.speed - drag * dt)
        elif state.speed < 0:
            state.speed = min(0.0, state.speed + drag * dt)

    # Over-speed bleed (e.g. nitro ended, entered grass, or finished).
    if state.speed > top_speed:
        state.speed = max(top_speed, state.speed - (420.0 if state.offroad else 165.0) * dt)

    if state.offroad and state.speed > top_speed:
        state.speed = max(top_speed, state.speed - 520.0 * dt)

    # --- Steering ---------------------------------------------------------
    steer = (1.0 if controls.right else 0.0) - (1.0 if controls.left else 0.0)
    if state.finished:
        steer = 0.0
    speed_ratio = min(1.0, abs(state.speed) / max(1.0, max_speed))
    low_speed_grip = min(1.0, abs(state.speed) / 52.0)
    high_speed_stability = 1.0 - 0.16 * speed_ratio
    direction = 1.0 if state.speed >= 0 else -1.0
    if steer != 0.0 and low_speed_grip > 0.0:
        state.angle += steer * handling * low_speed_grip * high_speed_stability * direction * dt
        state.angle = (state.angle + math.pi) % (2 * math.pi) - math.pi

    # --- Integrate position ----------------------------------------------
    state.x += math.cos(state.angle) * state.speed * dt
    state.y += math.sin(state.angle) * state.speed * dt

    proj = track.project(state.x, state.y, hint=state.seg_hint)
    state.seg_hint = proj.segment

    # --- Hard wall collision / clamping ----------------------------------
    if proj.distance > WALL_LIMIT:
        sign = 1.0 if proj.lateral >= 0 else -1.0
        state.x = proj.px + proj.nx * sign * WALL_LIMIT
        state.y = proj.py + proj.ny * sign * WALL_LIMIT
        # Scraping the wall costs speed. The first hit in a while is costlier
        # and generates a spark event for clients.
        state.speed *= max(0.0, 1.0 - (3.2 if state.wall_cooldown <= 0 else 1.8) * dt)
        if state.wall_cooldown <= 0.0:
            state.wall_cooldown = 0.16
            events.append("wall")
        proj = track.project(state.x, state.y, hint=state.seg_hint)
        state.seg_hint = proj.segment

    state.offroad = proj.distance > ROAD_HALF - 1.0
    heading_dot_tangent = math.cos(state.angle) * math.cos(proj.tangent_angle) + math.sin(state.angle) * math.sin(proj.tangent_angle)
    state.wrong_way = heading_dot_tangent < -0.2 and abs(state.speed) > 28.0 and not state.finished
    return proj, events
