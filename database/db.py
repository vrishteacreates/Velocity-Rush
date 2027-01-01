"""SQLite storage layer.

Each operation opens a short-lived connection so the database can safely be
used from FastAPI's threadpool, the async room ticker and the Streamlit
process without sharing connection objects. WAL mode keeps reads non-blocking
while a race result is being written.
"""

from __future__ import annotations

import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

POINTS_BY_POSITION = {1: 10, 2: 7, 3: 5, 4: 3, 5: 2, 6: 1}

SCHEMA = """
CREATE TABLE IF NOT EXISTS races (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('solo', 'multi')),
    track_id TEXT NOT NULL,
    laps INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    winner_name TEXT NOT NULL,
    player_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    race_id INTEGER NOT NULL REFERENCES races(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    player_key TEXT NOT NULL,
    car_id TEXT NOT NULL,
    color TEXT NOT NULL,
    position INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0,
    total_time REAL,
    best_lap REAL,
    laps_completed INTEGER NOT NULL DEFAULT 0,
    is_bot INTEGER NOT NULL DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_results_race ON results(race_id);
CREATE INDEX IF NOT EXISTS idx_results_player_key ON results(player_key);
CREATE INDEX IF NOT EXISTS idx_results_bot ON results(is_bot);
CREATE INDEX IF NOT EXISTS idx_races_finished ON races(finished_at DESC);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Database:
    def __init__(self, path: str | os.PathLike[str] | None = None) -> None:
        if path:
            resolved: str | os.PathLike[str] = path
        else:
            # Single source of truth for the default location (handles the
            # per-user folder used by the packaged Windows app).
            try:
                from backend.config import database_path

                resolved = database_path()
            except Exception:  # pragma: no cover - standalone use without backend
                resolved = os.environ.get("VELOCITY_DB_PATH") or "data/velocity_rush.db"
        self.path = str(resolved)
        self._write_lock = threading.Lock()
        if self.path != ":memory:":
            Path(self.path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
        self.initialise()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 15000")
        return conn

    def initialise(self) -> None:
        with self._write_lock:
            conn = self._connect()
            try:
                if self.path != ":memory:":
                    conn.execute("PRAGMA journal_mode = WAL")
                    conn.execute("PRAGMA synchronous = NORMAL")
                conn.executescript(SCHEMA)
                conn.commit()
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------
    def save_race(
        self,
        *,
        room_code: str,
        mode: str,
        track_id: str,
        laps: int,
        started_at: str | None,
        results: list[dict[str, Any]],
    ) -> int:
        """Persist one completed race and its classification atomically."""
        if not results:
            raise ValueError("Cannot save a race without results")
        finished_at = utc_now_iso()
        started = started_at or finished_at
        mode = "solo" if mode == "solo" else "multi"
        ordered = sorted(results, key=lambda r: int(r.get("position", 999)))
        winner = ordered[0].get("name", "Unknown") if ordered else "Unknown"
        with self._write_lock:
            conn = self._connect()
            try:
                with conn:
                    cur = conn.execute(
                        """
                        INSERT INTO races (room_code, mode, track_id, laps, started_at, finished_at, winner_name, player_count)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (room_code, mode, track_id, int(laps), started, finished_at, winner, len(ordered)),
                    )
                    race_id = int(cur.lastrowid)
                    rows = []
                    for r in ordered:
                        is_bot = bool(r.get("is_bot", False))
                        name = str(r.get("name", "Racer"))[:24]
                        player_id = str(r.get("player_id", ""))[:64]
                        position = int(r.get("position", 0))
                        finished_flag = bool(r.get("finished", False))
                        points = POINTS_BY_POSITION.get(position, 0) if finished_flag else 0
                        if is_bot:
                            points = 0
                            player_key = f"bot:{player_id}"
                        else:
                            player_key = name.strip().casefold()
                        rows.append(
                            (
                                race_id,
                                player_id,
                                name,
                                player_key,
                                str(r.get("car_id", "vortex-gt")),
                                str(r.get("color", "cryo")),
                                position,
                                1 if finished_flag else 0,
                                r.get("total_time"),
                                r.get("best_lap"),
                                int(r.get("laps_completed", 0)),
                                1 if is_bot else 0,
                                points,
                                finished_at,
                            )
                        )
                    conn.executemany(
                        """
                        INSERT INTO results
                            (race_id, player_id, player_name, player_key, car_id, color, position, finished,
                             total_time, best_lap, laps_completed, is_bot, points, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        rows,
                    )
                return race_id
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------
    def leaderboard(self, limit: int = 25, mode: str | None = None, track_id: str | None = None) -> list[dict[str, Any]]:
        limit = max(1, min(100, int(limit)))
        where = ["r.is_bot = 0"]
        params: list[Any] = []
        if mode in ("solo", "multi"):
            where.append("ra.mode = ?")
            params.append(mode)
        if track_id:
            where.append("ra.track_id = ?")
            params.append(track_id)
        where_sql = " AND ".join(where)
        params.append(limit)
        sql = f"""
            SELECT
                r.player_key AS player_key,
                (SELECT r2.player_name FROM results r2
                  WHERE r2.player_key = r.player_key AND r2.is_bot = 0
                  ORDER BY r2.id DESC LIMIT 1) AS player_name,
                SUM(r.points) AS points,
                COUNT(*) AS races,
                SUM(CASE WHEN r.position = 1 AND r.finished = 1 THEN 1 ELSE 0 END) AS wins,
                SUM(CASE WHEN r.finished = 1 THEN 1 ELSE 0 END) AS podiums,
                MIN(CASE WHEN r.finished = 1 THEN r.best_lap END) AS best_lap,
                ROUND(AVG(CASE WHEN r.finished = 1 THEN r.position END), 2) AS avg_position,
                ROUND(SUM(CASE WHEN r.finished = 1 THEN r.total_time ELSE 0 END), 2) AS total_race_time
            FROM results r
            JOIN races ra ON ra.id = r.race_id
            WHERE {where_sql}
            GROUP BY r.player_key
            ORDER BY points DESC, wins DESC, best_lap ASC, races DESC, player_name ASC
            LIMIT ?
        """
        conn = self._connect()
        try:
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()
        out = []
        for rank, row in enumerate(rows, start=1):
            item = dict(row)
            item["rank"] = rank
            item["best_lap"] = round(item["best_lap"], 3) if item["best_lap"] is not None else None
            item["avg_position"] = item["avg_position"] if item["avg_position"] is not None else None
            out.append(item)
        return out

    def history(self, limit: int = 12) -> list[dict[str, Any]]:
        limit = max(1, min(50, int(limit)))
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT ra.id, ra.room_code, ra.mode, ra.track_id, ra.laps, ra.started_at, ra.finished_at,
                       ra.winner_name, ra.player_count,
                       (SELECT COUNT(*) FROM results r WHERE r.race_id = ra.id AND r.is_bot = 0) AS human_players
                FROM races ra
                ORDER BY ra.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        finally:
            conn.close()
        return [dict(row) for row in rows]

    def stats(self) -> dict[str, Any]:
        conn = self._connect()
        try:
            races = conn.execute("SELECT COUNT(*) FROM races").fetchone()[0]
            drivers = conn.execute("SELECT COUNT(DISTINCT player_key) FROM results WHERE is_bot = 0").fetchone()[0]
            fastest = conn.execute(
                "SELECT MIN(best_lap) FROM results WHERE is_bot = 0 AND finished = 1 AND best_lap IS NOT NULL"
            ).fetchone()[0]
            races_by_mode = {
                row["mode"]: row["count"] for row in conn.execute("SELECT mode, COUNT(*) AS count FROM races GROUP BY mode")
            }
        finally:
            conn.close()
        return {
            "total_races": races,
            "total_drivers": drivers,
            "fastest_lap": round(fastest, 3) if fastest is not None else None,
            "solo_races": races_by_mode.get("solo", 0),
            "multiplayer_races": races_by_mode.get("multi", 0),
        }

    def total_races(self) -> int:
        conn = self._connect()
        try:
            return int(conn.execute("SELECT COUNT(*) FROM races").fetchone()[0])
        finally:
            conn.close()


_DB_LOCK = threading.Lock()
_DB_SINGLETON: Database | None = None


def get_database(path: str | os.PathLike[str] | None = None) -> Database:
    """Process-wide database singleton (path override mainly for tests)."""
    global _DB_SINGLETON
    with _DB_LOCK:
        if _DB_SINGLETON is None or (path is not None and str(path) != _DB_SINGLETON.path):
            _DB_SINGLETON = Database(path)
        return _DB_SINGLETON


def reset_database() -> None:
    global _DB_SINGLETON
    with _DB_LOCK:
        _DB_SINGLETON = None
