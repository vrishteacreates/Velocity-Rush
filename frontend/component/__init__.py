"""Streamlit custom component that embeds the Velocity Rush Canvas client.

The component points directly at ``frontend/game`` — the same static bundle the
FastAPI server hosts at ``/game/``. Streamlit serves those files to the iframe
and forwards keyword arguments as render args; ``frontend/game/js/streamlit.js``
speaks the static-component postMessage protocol.

Usage::

    from frontend.component import velocity_rush_game

    velocity_rush_game(api_base="http://127.0.0.1:8000", profile={...})
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import streamlit.components.v1 as components

GAME_DIR = Path(__file__).resolve().parent.parent / "game"

_component = components.declare_component("velocity_rush_game", path=str(GAME_DIR))


def velocity_rush_game(
    *,
    api_base: str = "",
    profile: dict[str, Any] | None = None,
    sound: bool = True,
    volume: float = 0.7,
    invite_code: str = "",
    key: str = "velocity_rush_game",
) -> Any:
    """Render the embedded game and return the component value (currently unused)."""
    return _component(
        api_base=api_base or "",
        profile=profile or {},
        sound=bool(sound),
        volume=float(volume),
        invite_code=invite_code or "",
        key=key,
        default=None,
    )


__all__ = ["GAME_DIR", "velocity_rush_game"]
