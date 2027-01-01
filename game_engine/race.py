"""Authoritative race simulation, lap validation, collisions and results."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any

from .ai import AIDriver
from .cars import get_car, get_color
from .physics import (
    CAR_COLLISION_RADIUS,
    INPUT_DEFAULT,
    CarState,
    RaceInput,
    initial_car_state,
    step_car,
)
from .tracks import CP_COUNT, WALL_HALF, Track, get_track

DEFAULT_LAPS = 3
MIN_LAPS = 1
MAX_LAPS = 5
MAX_RACERS = 8
DNF_POINTS = 0


@dataclass
class Racer:
    player_id: str
    slot: int
    name: str
    car_id: str
    color: str
    is_bot: bool
    car: dict[str, Any] = field(default_factory=dict)
    state: CarState | None = None  # assigned by Race.__init__
    ai: AIDriver | None = None
    input: RaceInput = field(default_factory=RaceInput)
    connected: bool = True
    retired: bool = False

    def __post_init__(self) -> None:
        self.car = get_car(self.car_id)


@dataclass
class RaceConfig:
    track_id: str = "neon-harbor"
    laps: int = DEFAULT_LAPS

    def normalised(self) -> "RaceConfig":
        laps = max(MIN_LAPS, min(MAX_LAPS, int(self.laps)))
        return RaceConfig(track_id=get_track(self.track_id).id, laps=laps)


class Race:
    """A deterministic server-side race for 1-8 cars (humans and/or bots)."""

    def __init__(self, config: RaceConfig, seeds: list[dict[str, Any]]) -> None:
        cfg = config.normalised()
        self.track: Track = get_track(cfg.track_id)
        self.laps: int = cfg.laps
        self.time: float = 0.0
        self.time_limit: float = max(70.0, 38.0 * self.laps)
        self.racers: dict[str, Racer] = {}
        self.by_slot: dict[int, Racer] = {}
        self.finish_order: list[str] = []
        self.standings: list[str] = []
        self.finished: bool = False
        for seed in seeds[:MAX_RACERS]:
            slot = int(seed["slot"])
            car_id = get_car(seed.get("car_id"))["id"]
            color = get_color(seed.get("color"))["id"]
            racer = Racer(
                player_id=str(seed["player_id"]),
                slot=slot,
                name=str(seed.get("name", "Racer")),
                car_id=car_id,
                color=color,
                is_bot=bool(seed.get("is_bot", False)),
            )
            racer.state = initial_car_state(car_id, slot, self.track, self.laps)
            racer.state.position = slot + 1
            if racer.is_bot:
                profile = seed.get("bot_profile") or {
                    "skill": float(seed.get("skill", 0.97)),
                    "nitro_bias": float(seed.get("nitro_bias", 0.85)),
                    "line_phase": float(seed.get("line_phase", slot * 1.1)),
                }
                racer.ai = AIDriver(profile, seed=int(seed.get("ai_seed", slot * 97 + 13)))
            self.racers[racer.player_id] = racer
            self.by_slot[slot] = racer
        self.standings = [r.player_id for r in sorted(self.racers.values(), key=lambda r: r.slot)]
        self._refresh_standings()

    # ------------------------------------------------------------------
    # Inputs & participants
    # ------------------------------------------------------------------
    def set_input(self, player_id: str, inp: RaceInput) -> None:
        racer = self.racers.get(player_id)
        if racer and not racer.is_bot:
            racer.input = inp

    def set_connected(self, player_id: str, connected: bool) -> None:
        racer = self.racers.get(player_id)
        if racer:
            racer.connected = connected
            if not connected:
                # The car is safely braked during the reconnection grace window.
                racer.input = RaceInput()

    def retire(self, player_id: str) -> None:
        """Permanently withdraw a disconnected/forfeited driver from the race."""
        racer = self.racers.get(player_id)
        if racer:
            racer.connected = False
            racer.retired = True
            racer.input = RaceInput()

    def racer(self, player_id: str) -> Racer | None:
        return self.racers.get(player_id)

    def seed_from_racer(self, racer: Racer) -> dict[str, Any]:
        seed: dict[str, Any] = {
            "player_id": racer.player_id,
            "slot": racer.slot,
            "name": racer.name,
            "car_id": racer.car_id,
            "color": racer.color,
            "is_bot": racer.is_bot,
        }
        return seed

    def human_players(self, connected_only: bool = False) -> list[Racer]:
        return [
            r
            for r in sorted(self.racers.values(), key=lambda r: r.slot)
            if not r.is_bot and not r.retired and (r.connected or not connected_only)
        ]

    # ------------------------------------------------------------------
    # Simulation
    # ------------------------------------------------------------------
    def step(self, dt: float) -> list[tuple[int, str]]:
        """Advance the simulation one fixed step and return (slot, event) pairs."""
        if self.finished:
            return []
        self.time = min(self.time_limit, self.time + dt)
        events: list[tuple[int, str]] = []
        projections: dict[int, Any] = {}
        active = sorted(self.racers.values(), key=lambda r: r.slot)

        for racer in active:
            st = racer.state
            if racer.is_bot and racer.ai is not None:
                controls = racer.ai.compute(st, racer.car, self.track, dt, self.racers)
            else:
                controls = racer.input
            # Retired humans are safely parked by emergency braking.
            if racer.retired and not st.finished:
                controls = RaceInput(brake=abs(st.speed) > 6.0)
            proj, car_events = step_car(st, controls, racer.car, dt, self.track, self.time)
            projections[racer.slot] = proj
            for ev in car_events:
                events.append((racer.slot, "car_" + ev if ev != "bump" else ev))

        # --- Car-to-car collision detection --------------------------------
        dirty_slots: set[int] = set()
        for i, a in enumerate(active):
            for b in active[i + 1 :]:
                if a.state.finished or b.state.finished:
                    continue
                dx = b.state.x - a.state.x
                dy = b.state.y - a.state.y
                dist_sq = dx * dx + dy * dy
                min_dist = CAR_COLLISION_RADIUS * 2.0
                if dist_sq >= min_dist * min_dist:
                    continue
                dist = math.sqrt(dist_sq)
                if dist < 1e-5:
                    nx, ny = 1.0, 0.0
                    dist = 0.0
                else:
                    nx, ny = dx / dist, dy / dist
                overlap = min_dist - dist
                a.state.x -= nx * overlap * 0.5
                a.state.y -= ny * overlap * 0.5
                b.state.x += nx * overlap * 0.5
                b.state.y += ny * overlap * 0.5
                dirty_slots.add(a.slot)
                dirty_slots.add(b.slot)
                # Bump speed penalties happen once per contact window.
                hit = False
                if a.state.bump_cooldown <= 0.0:
                    hit = True
                    a.state.bump_cooldown = 0.28
                if b.state.bump_cooldown <= 0.0:
                    hit = True
                    b.state.bump_cooldown = 0.28
                if hit:
                    # The faster car loses more speed; the slower car gets a
                    # small shunt forward. Keeps bumper cars lively but fair.
                    sa, sb = a.state.speed, b.state.speed
                    if sa > sb + 10 and sa > 0:
                        a.state.speed *= 0.86
                        b.state.speed = min(b.car["max_speed"] * 1.35, max(sb, 0.0) + 14.0)
                    elif sb > sa + 10 and sb > 0:
                        b.state.speed *= 0.86
                        a.state.speed = min(a.car["max_speed"] * 1.35, max(sa, 0.0) + 14.0)
                    else:
                        a.state.speed *= 0.93
                        b.state.speed *= 0.93
                    events.append((a.slot, "bump"))
                    events.append((b.slot, "bump"))

        for slot in dirty_slots:
            racer = self.by_slot[slot]
            st = racer.state
            proj = self.track.project(st.x, st.y, hint=st.seg_hint)
            limit = WALL_HALF - 13.0
            if proj.distance > limit:
                sign = 1.0 if proj.lateral >= 0 else -1.0
                st.x = proj.px + proj.nx * sign * limit
                st.y = proj.py + proj.ny * sign * limit
                proj = self.track.project(st.x, st.y, hint=proj.segment)
            st.seg_hint = proj.segment
            projections[slot] = proj

        # --- Checkpoint validation, laps and timing ------------------------
        for racer in active:
            st = racer.state
            proj = projections[racer.slot]
            st.progress = proj.progress
            sector = self.track.sector_at(proj.progress)
            st.sector = sector
            st.offroad = proj.distance > 84.0 - 1.0

            if st.finished or racer.retired:
                st.race_progress = float(self.laps + 1) if st.finished else st.race_progress
                continue

            if sector == st.next_cp:
                if st.next_cp == 0:
                    # Crossed the start/finish line in the forward direction
                    # after visiting every intermediate sector in order.
                    lap_time = max(0.0, self.time - st.lap_started_at)
                    st.last_lap = lap_time
                    if st.best_lap is None or lap_time < st.best_lap:
                        st.best_lap = lap_time
                    st.lap_started_at = self.time
                    st.lap += 1
                    st.next_cp = 1
                    if st.lap > self.laps:
                        st.finished = True
                        st.finish_time = self.time
                        st.race_progress = float(self.laps + 1)
                        self.finish_order.append(racer.player_id)
                        st.position = len(self.finish_order)
                        events.append((racer.slot, "finish"))
                    else:
                        events.append((racer.slot, "lap"))
                else:
                    st.next_cp = (st.next_cp + 1) % CP_COUNT

            if not st.finished:
                # Total completed distance in laps; continuous across the line.
                st.race_progress = (st.lap - 1) + st.progress

        self._refresh_standings()
        if all(r.state.finished or r.retired for r in self.racers.values()) or not self.racers:
            self.finished = True
        return events

    def _refresh_standings(self) -> None:
        def sort_key(racer: Racer) -> tuple[int, float, int]:
            # Retired drivers rank behind everyone still racing.
            st = racer.state
            if st.finished:
                return (0, st.finish_time if st.finish_time is not None else 1e9, racer.slot)
            if racer.retired:
                return (2, -st.race_progress, racer.slot)
            return (1, -st.race_progress, racer.slot)

        ordered = sorted(self.racers.values(), key=sort_key)
        self.standings = [r.player_id for r in ordered]
        for idx, racer in enumerate(ordered, start=1):
            racer.state.position = idx

    # ------------------------------------------------------------------
    # State export
    # ------------------------------------------------------------------
    def elapsed(self) -> float:
        return round(self.time, 3)

    def expired(self) -> bool:
        return self.time >= self.time_limit

    @property
    def all_finished(self) -> bool:
        return all(r.state.finished or r.retired for r in self.racers.values())

    def count_humans(self) -> tuple[int, int]:
        """Return (connected humans, connected humans still racing)."""
        humans = self.human_players(connected_only=True)
        still_racing = sum(1 for r in humans if not r.state.finished)
        return len(humans), still_racing

    def snapshot_payload(self, ts_ms: float | None = None) -> dict[str, Any]:
        return {
            "t": "s",
            "ts": round(ts_ms if ts_ms is not None else time.time() * 1000.0, 1),
            "rt": round(self.time, 3),
            "c": [self.by_slot[slot].state.snapshot() for slot in sorted(self.by_slot)],
            "f": len(self.finish_order),
            "n": len(self.racers),
        }

    def results(self) -> list[dict[str, Any]]:
        """Final classification ordered by official position."""
        out: list[dict[str, Any]] = []
        for racer in sorted(self.racers.values(), key=lambda r: r.state.position):
            st = racer.state
            completed = self.laps if st.finished else min(self.laps, max(0, st.lap - 1))
            out.append(
                {
                    "player_id": racer.player_id,
                    "slot": racer.slot,
                    "name": racer.name,
                    "car_id": racer.car_id,
                    "color": racer.color,
                    "is_bot": racer.is_bot,
                    "position": st.position,
                    "finished": st.finished,
                    "total_time": round(st.finish_time, 3) if st.finished and st.finish_time is not None else None,
                    "best_lap": round(st.best_lap, 3) if st.best_lap is not None else None,
                    "last_lap": round(st.last_lap, 3) if st.last_lap is not None else None,
                    "laps_completed": completed,
                    "race_progress": round(st.race_progress, 4),
                }
            )
        return out

    def standings_payload(self) -> list[dict[str, Any]]:
        """Lightweight live order for room state events."""
        out = []
        for pid in self.standings:
            r = self.racers[pid]
            out.append(
                {
                    "player_id": pid,
                    "slot": r.slot,
                    "position": r.state.position,
                    "lap": min(r.state.lap, self.laps),
                    "finished": r.state.finished,
                    "progress": round(r.state.race_progress, 4),
                }
            )
        return out
