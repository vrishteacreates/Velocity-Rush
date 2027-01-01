"""Server-side AI drivers for single-player practice races.

AI drivers produce the same 5-button inputs as human clients and are simulated
through the exact same physics. Their personalities come from original names,
car choices and a small skill profile (cornering confidence, nitro usage and
line variation).
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Any

from .physics import CarState, RaceInput
from .tracks import Track

BOT_ROSTER: list[dict[str, Any]] = [
    {"name": "Nova", "car_id": "nova-ev", "color": "violet", "skill": 0.985, "nitro_bias": 0.90, "line_phase": 0.2},
    {"name": "Blaze", "car_id": "blaze-r", "color": "inferno", "skill": 0.965, "nitro_bias": 1.00, "line_phase": 1.4},
    {"name": "Kestrel", "car_id": "kestrel-x", "color": "acid", "skill": 0.995, "nitro_bias": 0.72, "line_phase": 2.6},
    {"name": "Titan", "car_id": "titan-v8", "color": "crimson", "skill": 0.955, "nitro_bias": 0.85, "line_phase": 3.8},
    {"name": "Vortex", "car_id": "vortex-gt", "color": "cryo", "skill": 0.975, "nitro_bias": 0.82, "line_phase": 5.0},
    {"name": "Phantom", "car_id": "phantom-s", "color": "magenta", "skill": 1.005, "nitro_bias": 0.94, "line_phase": 0.9},
    {"name": "Apex", "car_id": "kestrel-x", "color": "solar", "skill": 0.985, "nitro_bias": 0.80, "line_phase": 2.1},
]


def pick_bot_roster(count: int, seed: int | None = None) -> list[dict[str, Any]]:
    """Pick ``count`` distinct AI personalities, deterministic unless seeded."""
    rng = random.Random(seed)
    roster = list(BOT_ROSTER)
    rng.shuffle(roster)
    return roster[:count]


@dataclass
class AiBrain:
    skill: float
    nitro_bias: float
    line_phase: float
    rng: random.Random
    # Driver state memory
    stuck_time: float = 0.0
    reverse_time: float = 0.0
    steer_dir: int = 0  # -1 left, +1 right, 0 straight
    nitro_hold: float = 0.0
    mistake_timer: float = 0.0
    next_mistake: float = 14.0


class AIDriver:
    """Computes per-tick inputs for one AI-controlled racer."""

    def __init__(self, profile: dict[str, Any], seed: int = 0) -> None:
        rng = random.Random(seed)
        self.brain = AiBrain(
            skill=float(profile.get("skill", 0.97)),
            nitro_bias=float(profile.get("nitro_bias", 0.85)),
            line_phase=float(profile.get("line_phase", rng.random() * math.tau)),
            rng=rng,
            next_mistake=rng.uniform(11.0, 22.0),
        )

    def compute(
        self,
        state: CarState,
        car: dict[str, Any],
        track: Track,
        dt: float,
        racers: dict[int, Any],
    ) -> RaceInput:
        b = self.brain
        car_max = float(car["max_speed"])
        handling = float(car["handling"])

        if state.finished:
            return RaceInput()

        # Occasional small human-like mistakes keep the bots beatable and alive.
        b.next_mistake -= dt
        if b.next_mistake <= 0:
            b.next_mistake = b.rng.uniform(13.0, 26.0)
            b.mistake_timer = b.rng.uniform(0.25, 0.55)
        if b.mistake_timer > 0:
            b.mistake_timer = max(0.0, b.mistake_timer - dt)

        progress = state.progress
        length = track.length

        # Smooth racing line: gently oscillate around the centre line, tighter
        # in corners. Lateral offsets are kept well within the asphalt.
        line_wave = math.sin(progress * math.tau * 2.0 + b.line_phase) * 18.0
        line_wave += math.sin(progress * math.tau * 5.0 + b.line_phase * 0.7) * 6.0
        target_lateral = line_wave * b.skill

        # Simple overtaking / avoidance: look for a car directly ahead and pull
        # to the side with more room.
        for other in racers.values():
            if other.state.slot == state.slot:
                continue
            if other.state.finished:
                continue
            gap = (other.state.progress - progress) % 1.0
            if 0.0 < gap * length < 105.0 and abs(other.state.x - state.x) + abs(other.state.y - state.y) < 130.0:
                # Prefer passing on the side opposite the other car's lateral.
                other_lat = other.state.y - state.y
                avoid_side = -1.0 if other_lat >= 0 else 1.0
                target_lateral = max(-52.0, min(52.0, target_lateral + avoid_side * 30.0))
                break

        # Look ahead proportional to speed, aimed at a point on our line.
        look_px = 78.0 + abs(state.speed) * 0.46
        target_progress = (progress + look_px / length) % 1.0
        tx, ty, _ = track.point_at(target_progress, target_lateral)
        desired = math.atan2(ty - state.y, tx - state.x)
        diff = (desired - state.angle + math.pi) % math.tau - math.pi

        # Steering with hysteresis: aim to keep angular error near zero.
        if diff > 0.035:
            b.steer_dir = 1
        elif diff < -0.035:
            b.steer_dir = -1
        elif abs(diff) < 0.012:
            b.steer_dir = 0

        left = b.steer_dir < 0
        right = b.steer_dir > 0

        # Corner speed: evaluate the tightest curvature in the braking zone.
        brake_zone = max(95.0, (abs(state.speed) ** 2) / 900.0)
        k_brake = track.max_curvature_ahead(progress + 0.006, brake_zone)
        k_turn = track.max_curvature_ahead(progress, 85.0)
        corner_k = max(k_brake, k_turn * 0.82, 1e-5)
        # A car can hold roughly handling*0.86 / curvature px/s on the server
        # physics; using a slightly conservative factor leaves margin for error.
        v_corner = handling * 0.86 * b.skill / corner_k
        v_corner = min(v_corner, car_max * (1.0 + 0.38 * b.nitro_bias))
        v_corner *= 0.90 if b.mistake_timer > 0 else 1.0

        # Stuck recovery: reverse out with opposite lock if pinned or spun.
        if b.reverse_time > 0:
            b.reverse_time = max(0.0, b.reverse_time - dt)
            return RaceInput(brake=True, left=right, right=not right)  # type: ignore[arg-type]
        if abs(state.speed) < 16.0 and not state.offroad:
            b.stuck_time += dt
        else:
            b.stuck_time = 0.0
        if b.stuck_time > 0.95:
            b.stuck_time = 0.0
            b.reverse_time = 0.52
            b.steer_dir = -b.steer_dir or 1
            return RaceInput(brake=True, left=True, right=False)

        brake = False
        throttle = True
        if state.speed > v_corner * 1.035:
            brake = True
            throttle = False
        elif state.speed > v_corner:
            throttle = False

        # Don't floor the throttle while pointing far away from the target.
        if abs(diff) > 1.15 and state.speed > 150.0:
            throttle = False
            if state.speed > 190.0:
                brake = True

        # Nitro only on a clear straight and when the car is settled.
        nitro = False
        k_clear = track.max_curvature_ahead(progress + 0.012, 300.0)
        if (
            state.nitro > 28.0
            and k_clear < 0.0042
            and abs(diff) < 0.16
            and state.speed > 170.0
            and not brake
            and b.mistake_timer <= 0
            and not state.offroad
        ):
            nitro = True
        if state.nitro < 5.0:
            nitro = False

        # If stuck against a wall, steer back toward the centre line.
        if state.offroad and abs(state.speed) < 120.0:
            tx0, ty0, _ = track.point_at((progress + 0.025) % 1.0, 0.0)
            desired_center = math.atan2(ty0 - state.y, tx0 - state.x)
            d2 = (desired_center - state.angle + math.pi) % math.tau - math.pi
            if d2 > 0.05:
                left, right = False, True
            elif d2 < -0.05:
                left, right = True, False

        return RaceInput(throttle=throttle, brake=brake, left=left, right=right, nitro=nitro)
