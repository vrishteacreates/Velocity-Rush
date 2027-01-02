"""Regression tests for the race HUD stacking order (touch pedals vs countdown).

On phones the on-screen pedals must sit above the countdown overlay so a player
can press and hold GAS during the 3-2-1 countdown and launch the instant the
lights go out. A lower z-index made the pedals unclickable for those 3 seconds.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CSS_PATH = ROOT / "frontend" / "game" / "styles.css"


def _css() -> str:
    return CSS_PATH.read_text(encoding="utf-8")


def _rule(selector: str) -> str:
    pattern = re.compile(r"(?m)^" + re.escape(selector) + r"\s*\{([^}]*)\}")
    match = pattern.search(_css())
    assert match, f"missing CSS rule for {selector}"
    return match.group(1)


def _z_index(selector: str) -> int:
    match = re.search(r"z-index\s*:\s*(-?\d+)", _rule(selector))
    assert match, f"{selector} has no numeric z-index"
    return int(match.group(1))


def test_touch_pedals_stack_above_countdown_overlay():
    assert _z_index(".touch-controls") > _z_index(".countdown-overlay")


def test_mouse_pad_stacks_above_countdown_overlay():
    assert _z_index(".mouse-pad") > _z_index(".countdown-overlay")


def test_touch_pedals_hidden_when_results_are_open():
    css = _css()
    assert re.search(
        r"(?m)^\.touch-mode\.results-open \.touch-controls\s*\{[^}]*display\s*:\s*none", css
    )
