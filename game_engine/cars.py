"""Car and colour catalogue shared by the server and the frontend config API.

All values are original game-balancing data for Velocity Rush. The frontend only
uses these figures for display and garage previews; physics always runs on the
server using the same catalogue.
"""

from __future__ import annotations

from typing import Any


CAR_CATALOG: list[dict[str, Any]] = [
    {
        "id": "vortex-gt",
        "name": "Vortex GT",
        "manufacturer": "Aether Motors",
        "tagline": "Balanced grand tourer with a razor-sharp front end.",
        "style": "gt",
        "accent": "#f4f8ff",
        "stats": {"speed": 7, "accel": 7, "handling": 7, "nitro": 7},
        "max_speed": 276.0,
        "acceleration": 332.0,
        "braking": 570.0,
        "handling": 2.68,
        "nitro_power": 1.42,
        "nitro_drain": 26.0,
        "nitro_regen": 7.5,
    },
    {
        "id": "blaze-r",
        "name": "Blaze R",
        "manufacturer": "Redline Works",
        "tagline": "Twin-turbo muscle built to own the longest straight.",
        "style": "muscle",
        "accent": "#ffb347",
        "stats": {"speed": 10, "accel": 7, "handling": 5, "nitro": 7},
        "max_speed": 308.0,
        "acceleration": 318.0,
        "braking": 530.0,
        "handling": 2.28,
        "nitro_power": 1.40,
        "nitro_drain": 28.0,
        "nitro_regen": 7.0,
    },
    {
        "id": "kestrel-x",
        "name": "Kestrel X",
        "manufacturer": "Kestrel Dynamics",
        "tagline": "Featherweight apex hunter that carves every corner.",
        "style": "hyper",
        "accent": "#e8fbff",
        "stats": {"speed": 7, "accel": 7, "handling": 10, "nitro": 6},
        "max_speed": 278.0,
        "acceleration": 342.0,
        "braking": 600.0,
        "handling": 3.08,
        "nitro_power": 1.36,
        "nitro_drain": 24.0,
        "nitro_regen": 8.0,
    },
    {
        "id": "titan-v8",
        "name": "Titan V8",
        "manufacturer": "Titan Foundry",
        "tagline": "Explosive launch off the line. Heavy metal, zero apology.",
        "style": "muscle",
        "accent": "#ff7a1a",
        "stats": {"speed": 8, "accel": 10, "handling": 6, "nitro": 6},
        "max_speed": 288.0,
        "acceleration": 392.0,
        "braking": 552.0,
        "handling": 2.46,
        "nitro_power": 1.42,
        "nitro_drain": 30.0,
        "nitro_regen": 6.8,
    },
    {
        "id": "nova-ev",
        "name": "Nova EV",
        "manufacturer": "Nova Voltaic",
        "tagline": "Instant electric torque and a plasma nitro core.",
        "style": "ev",
        "accent": "#9dffef",
        "stats": {"speed": 8, "accel": 9, "handling": 7, "nitro": 10},
        "max_speed": 290.0,
        "acceleration": 372.0,
        "braking": 545.0,
        "handling": 2.66,
        "nitro_power": 1.58,
        "nitro_drain": 21.0,
        "nitro_regen": 10.0,
    },
    {
        "id": "phantom-s",
        "name": "Phantom S",
        "manufacturer": "Phantom Race Division",
        "tagline": "Le Mans prototype DNA with a street-legal attitude.",
        "style": "hyper",
        "accent": "#d9c8ff",
        "stats": {"speed": 9, "accel": 8, "handling": 8, "nitro": 8},
        "max_speed": 298.0,
        "acceleration": 352.0,
        "braking": 575.0,
        "handling": 2.84,
        "nitro_power": 1.46,
        "nitro_drain": 25.0,
        "nitro_regen": 8.2,
    },
]

COLOR_CATALOG: list[dict[str, str]] = [
    {"id": "cryo", "name": "Cryo Blue", "hex": "#18d8ff"},
    {"id": "violet", "name": "Ultra Violet", "hex": "#9d5cff"},
    {"id": "inferno", "name": "Inferno Orange", "hex": "#ff7a1a"},
    {"id": "magenta", "name": "Pink Venom", "hex": "#ff2d8d"},
    {"id": "acid", "name": "Acid Lime", "hex": "#b6ff32"},
    {"id": "crimson", "name": "Crimson Fury", "hex": "#ff3347"},
    {"id": "frost", "name": "Arctic White", "hex": "#e9f2ff"},
    {"id": "solar", "name": "Solar Gold", "hex": "#ffc531"},
]

DEFAULT_CAR_ID = "vortex-gt"
DEFAULT_COLOR_ID = "cryo"

_CARS_BY_ID = {car["id"]: car for car in CAR_CATALOG}
_COLORS_BY_ID = {color["id"]: color for color in COLOR_CATALOG}


def get_car(car_id: str | None) -> dict[str, Any]:
    """Return a car definition, falling back to the default car."""
    return _CARS_BY_ID.get(car_id or "", _CARS_BY_ID[DEFAULT_CAR_ID])


def get_color(color_id: str | None) -> dict[str, str]:
    """Return a colour definition, falling back to the default colour."""
    return _COLORS_BY_ID.get(color_id or "", _COLORS_BY_ID[DEFAULT_COLOR_ID])
