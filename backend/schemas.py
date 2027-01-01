"""Pydantic response models for the public HTTP API."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ServiceStats(BaseModel):
    rooms: int
    online_players: int
    active_races: int


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    app: str
    version: str
    server_time: float
    multiplayer: ServiceStats
    total_races: int


class LeaderboardEntry(BaseModel):
    rank: int
    player_key: str
    player_name: str
    points: int
    races: int
    wins: int
    podiums: int
    best_lap: float | None
    avg_position: float | None
    total_race_time: float


class CareerStats(BaseModel):
    total_races: int
    total_drivers: int
    fastest_lap: float | None
    solo_races: int
    multiplayer_races: int


class LeaderboardResponse(BaseModel):
    entries: list[LeaderboardEntry]
    stats: CareerStats
    filters: dict[str, str | None]
    generated_at: float


class HistoryEntry(BaseModel):
    id: int
    room_code: str
    mode: Literal["solo", "multi"]
    track_id: str
    laps: int
    started_at: str
    finished_at: str
    winner_name: str
    player_count: int
    human_players: int


class HistoryResponse(BaseModel):
    entries: list[HistoryEntry]


class ConfigResponse(BaseModel):
    app: str
    version: str
    cars: list[dict[str, Any]]
    colors: list[dict[str, str]]
    tracks: list[dict[str, Any]]
    defaults: dict[str, Any]
    limits: dict[str, Any]
    public_game_url: str


class ErrorResponse(BaseModel):
    detail: str = Field(examples=["Room not found"])
