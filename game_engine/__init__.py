"""Server-authoritative game engine for Velocity Rush."""

from .cars import CAR_CATALOG, COLOR_CATALOG, DEFAULT_CAR_ID, DEFAULT_COLOR_ID, get_car, get_color
from .physics import INPUT_DEFAULT, CarState, RaceInput
from .race import DEFAULT_LAPS, MAX_LAPS, MIN_LAPS, Race, RaceConfig
from .tracks import CP_COUNT, TRACK_CATALOG, Track, get_track, list_tracks

__all__ = [
    "CAR_CATALOG",
    "COLOR_CATALOG",
    "DEFAULT_CAR_ID",
    "DEFAULT_COLOR_ID",
    "INPUT_DEFAULT",
    "CarState",
    "RaceInput",
    "Race",
    "RaceConfig",
    "DEFAULT_LAPS",
    "MIN_LAPS",
    "MAX_LAPS",
    "CP_COUNT",
    "TRACK_CATALOG",
    "Track",
    "get_track",
    "list_tracks",
    "get_car",
    "get_color",
]
