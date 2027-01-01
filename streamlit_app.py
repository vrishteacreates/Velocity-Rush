"""Velocity Rush — Streamlit command center.

Streamlit owns the *shell*: driver profile, livery/circuit selection, sound
preferences and connection diagnostics. The real-time game itself is a Canvas
application embedded as a custom component, so Streamlit reruns never touch the
60 FPS race loop. Real-time state lives entirely in the FastAPI/WebSocket
service (``backend.main:app``).

Run locally with ``python main.py`` (starts both services) or::

    streamlit run streamlit_app.py
"""

from __future__ import annotations

import html
import json
import os
import re
from collections.abc import Mapping
from typing import Any
from urllib.error import URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import streamlit as st

from backend.config import APP_VERSION, normalize_base_url
from frontend.component import velocity_rush_game

# ---------------------------------------------------------------------------
# Static fallbacks (used only while the API is unreachable)
# ---------------------------------------------------------------------------

FALLBACK_CARS: list[dict[str, Any]] = [
    {"id": "vortex-gt", "name": "Vortex GT", "tagline": "Balanced grand tourer with a razor-sharp front end."},
    {"id": "blaze-r", "name": "Blaze R", "tagline": "Twin-turbo muscle built to own the longest straight."},
    {"id": "kestrel-x", "name": "Kestrel X", "tagline": "Featherweight apex hunter that carves every corner."},
    {"id": "titan-v8", "name": "Titan V8", "tagline": "Explosive launch off the line. Heavy metal, zero apology."},
    {"id": "nova-ev", "name": "Nova EV", "tagline": "Instant electric torque and a plasma nitro core."},
    {"id": "phantom-s", "name": "Phantom S", "tagline": "Le Mans prototype DNA with a street-legal attitude."},
]

FALLBACK_COLORS: list[dict[str, Any]] = [
    {"id": "cryo", "name": "Cryo Blue", "hex": "#18d8ff"},
    {"id": "violet", "name": "Ultra Violet", "hex": "#9d5cff"},
    {"id": "inferno", "name": "Inferno Orange", "hex": "#ff7a1a"},
    {"id": "magenta", "name": "Pink Venom", "hex": "#ff2d8d"},
    {"id": "acid", "name": "Acid Lime", "hex": "#b6ff32"},
    {"id": "crimson", "name": "Crimson Fury", "hex": "#ff3347"},
    {"id": "frost", "name": "Arctic White", "hex": "#e9f2ff"},
    {"id": "solar", "name": "Solar Gold", "hex": "#ffc531"},
]

FALLBACK_TRACKS: list[dict[str, Any]] = [
    {"id": "neon-harbor", "name": "Neon Harbor", "difficulty": "Easy", "tagline": "A flowing waterfront sweep under electric city lights."},
    {"id": "sunset-canyon", "name": "Sunset Canyon", "difficulty": "Medium", "tagline": "Rhythm-breaking esses carved through a desert mesa."},
    {"id": "midnight-circuit", "name": "Midnight Circuit", "difficulty": "Hard", "tagline": "High-speed sweepers and a brutal final sector."},
]

DEFAULTS = {"car_id": "vortex-gt", "color_id": "cryo", "track_id": "neon-harbor", "laps": 3}

# ---------------------------------------------------------------------------
# Page config + styling
# ---------------------------------------------------------------------------


def _inject_css() -> None:
    st.markdown(
        """
        <style>
        @import url('https://fonts.googleapis.com/css2?family=Orbitron:wght@600;700;800;900&family=Rajdhani:wght@500;600;700&display=swap');

        :root {
          --vr-cyan: #18d8ff;
          --vr-blue: #3d7bff;
          --vr-violet: #9d5cff;
          --vr-orange: #ff7a1a;
          --vr-green: #35f0a8;
          --vr-text: #e8edff;
          --vr-muted: #93a0c6;
          --vr-line: rgba(120, 160, 255, 0.16);
        }

        html, body, [class*="css"] { font-family: 'Rajdhani', 'Segoe UI', sans-serif; }

        [data-testid="stAppViewContainer"] {
          background:
            radial-gradient(1100px 520px at 82% -8%, rgba(157, 92, 255, 0.22), transparent 60%),
            radial-gradient(900px 480px at 8% 4%, rgba(24, 216, 255, 0.16), transparent 60%),
            radial-gradient(800px 420px at 50% 110%, rgba(255, 122, 26, 0.10), transparent 62%),
            #05070f;
          color: var(--vr-text);
        }
        [data-testid="stHeader"] { background: transparent; }
        [data-testid="stMain"] .block-container {
          max-width: 1500px;
          padding-top: 1.1rem;
          padding-bottom: 2.2rem;
          padding-left: 1.6rem;
          padding-right: 1.6rem;
        }
        [data-testid="stSidebar"] {
          background: linear-gradient(180deg, #0a0f22 0%, #070a16 100%);
          border-right: 1px solid var(--vr-line);
        }
        [data-testid="stSidebar"] .block-container,
        [data-testid="stSidebarContent"] { padding-top: 0.4rem; }
        [data-testid="stSidebar"] hr { border-color: var(--vr-line); opacity: 0.8; }

        /* ---------- Hero ---------- */
        .vr-hero {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
          gap: 16px 28px; padding: 20px 24px; margin-bottom: 14px;
          border: 1px solid var(--vr-line); border-radius: 18px;
          background:
            linear-gradient(135deg, rgba(24, 216, 255, 0.10) 0%, rgba(12, 17, 36, 0.86) 38%, rgba(157, 92, 255, 0.14) 100%);
          box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.05);
          position: relative; overflow: hidden;
        }
        .vr-hero::after {
          content: ""; position: absolute; right: -60px; top: -80px; width: 280px; height: 280px;
          background: radial-gradient(circle, rgba(255, 122, 26, 0.22), transparent 62%); pointer-events: none;
        }
        .vr-eyebrow {
          font-family: 'Orbitron', sans-serif; font-size: 0.66rem; letter-spacing: 0.24em;
          color: var(--vr-cyan); text-transform: uppercase; display: flex; align-items: center; gap: 8px;
        }
        .vr-eyebrow i {
          width: 22px; height: 2px; border-radius: 2px; display: inline-block;
          background: linear-gradient(90deg, var(--vr-cyan), var(--vr-orange));
        }
        .vr-title {
          font-family: 'Orbitron', sans-serif; font-weight: 900; font-size: clamp(1.7rem, 3.2vw, 2.65rem);
          letter-spacing: 0.04em; line-height: 1.02; margin: 8px 0 6px 0; color: #fff;
        }
        .vr-title span {
          background: linear-gradient(90deg, #ffb347 0%, #ff7a1a 42%, #ff2d8d 78%, #9d5cff 100%);
          -webkit-background-clip: text; background-clip: text; color: transparent;
        }
        .vr-sub {
          margin: 0; max-width: 640px; font-size: 1.02rem; font-weight: 500;
          color: var(--vr-muted); line-height: 1.4;
        }
        .vr-stats { display: flex; flex-wrap: wrap; gap: 10px; position: relative; z-index: 1; }
        .vr-stat {
          min-width: 112px; padding: 10px 14px 9px; border-radius: 12px;
          background: rgba(7, 11, 24, 0.72); border: 1px solid var(--vr-line);
        }
        .vr-stat b {
          display: block; font-family: 'Orbitron', sans-serif; font-size: 1.12rem; font-weight: 800;
          color: #fff; letter-spacing: 0.03em;
        }
        .vr-stat span {
          font-size: 0.66rem; letter-spacing: 0.16em; text-transform: uppercase; color: var(--vr-muted);
        }
        .vr-stat.ok b { color: var(--vr-green); }
        .vr-stat.down b { color: #ff5d6e; }
        .vr-stat.accent b { color: var(--vr-orange); }

        .vr-invite {
          display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px;
          margin: 0 0 12px 0; padding: 11px 16px; border-radius: 12px;
          border: 1px solid rgba(255, 122, 26, 0.45);
          background: linear-gradient(90deg, rgba(255, 122, 26, 0.16), rgba(157, 92, 255, 0.12));
          font-weight: 600; letter-spacing: 0.04em; color: #ffe4cc;
        }
        .vr-invite code {
          font-family: 'Orbitron', sans-serif; font-size: 1rem; letter-spacing: 0.18em;
          padding: 3px 10px; border-radius: 8px; background: rgba(5, 8, 18, 0.75); color: var(--vr-cyan);
          border: 1px solid var(--vr-line);
        }
        .vr-offline {
          margin: 0 0 12px 0; padding: 11px 16px; border-radius: 12px;
          border: 1px solid rgba(255, 93, 110, 0.4); background: rgba(255, 93, 110, 0.10);
          color: #ffd3d8; font-weight: 600;
        }
        .vr-offline code { color: #ffb3bc; }

        /* ---------- Sidebar brand + labels ---------- */
        .vr-brand { display: flex; align-items: center; gap: 12px; padding: 6px 2px 4px 2px; }
        .vr-brand-mark {
          width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center;
          font-family: 'Orbitron', sans-serif; font-weight: 900; font-size: 1.25rem; color: #fff;
          background: linear-gradient(135deg, var(--vr-cyan), var(--vr-blue) 48%, var(--vr-violet));
          box-shadow: 0 0 22px rgba(24, 216, 255, 0.35);
        }
        .vr-brand-name {
          font-family: 'Orbitron', sans-serif; font-weight: 800; letter-spacing: 0.08em;
          font-size: 1.02rem; line-height: 1.1; color: #fff;
        }
        .vr-brand-name span { display: block; color: var(--vr-orange); font-size: 0.78rem; letter-spacing: 0.22em; }
        .vr-section {
          font-family: 'Orbitron', sans-serif; font-size: 0.64rem; letter-spacing: 0.22em;
          text-transform: uppercase; color: var(--vr-cyan); margin: 4px 0 2px 0;
          display: flex; align-items: center; gap: 8px;
        }
        .vr-section::after { content: ""; flex: 1; height: 1px; background: var(--vr-line); }
        .vr-swatches { display: flex; flex-wrap: wrap; gap: 6px; margin: 2px 0 4px 0; }
        .vr-swatch {
          width: 18px; height: 18px; border-radius: 50%; border: 2px solid rgba(255, 255, 255, 0.18);
          box-shadow: 0 0 10px rgba(0, 0, 0, 0.4);
        }
        .vr-swatch.active { border-color: #fff; box-shadow: 0 0 0 2px rgba(24, 216, 255, 0.55), 0 0 14px rgba(24, 216, 255, 0.55); }
        .vr-pill {
          display: inline-flex; align-items: center; gap: 8px; padding: 5px 11px; border-radius: 999px;
          font-size: 0.76rem; font-weight: 700; letter-spacing: 0.08em; border: 1px solid var(--vr-line);
          background: rgba(8, 12, 26, 0.7); color: var(--vr-muted);
        }
        .vr-pill i { width: 8px; height: 8px; border-radius: 50%; background: #6b7699; display: inline-block; }
        .vr-pill.online { color: #c9ffe9; border-color: rgba(53, 240, 168, 0.4); }
        .vr-pill.online i { background: var(--vr-green); box-shadow: 0 0 10px var(--vr-green); }
        .vr-pill.offline { color: #ffd3d8; border-color: rgba(255, 93, 110, 0.4); }
        .vr-pill.offline i { background: #ff5d6e; box-shadow: 0 0 10px #ff5d6e; }
        .vr-foot {
          margin-top: 14px; padding: 12px 16px; border-radius: 12px; border: 1px dashed var(--vr-line);
          color: var(--vr-muted); font-size: 0.86rem; line-height: 1.45; background: rgba(8, 12, 26, 0.5);
        }
        .vr-foot b { color: var(--vr-text); }
        .vr-foot code { color: var(--vr-cyan); }

        /* ---------- Sidebar: How to Play ---------- */
        .vr-howto { font-size: 0.86rem; line-height: 1.34; color: #c3cfee; }
        .vr-howto-row {
          display: flex; align-items: center; gap: 8px; padding: 3px 0;
          border-bottom: 1px dashed rgba(120, 160, 255, 0.13);
        }
        .vr-howto-row:last-of-type { border-bottom: 0; }
        .vr-howto-row > span:last-child { font-weight: 600; letter-spacing: 0.02em; color: #e6ecff; white-space: nowrap; }
        .vr-keys { display: inline-flex; flex-wrap: wrap; gap: 3px; min-width: 104px; }
        .vr-howto kbd {
          display: inline-grid; place-items: center; min-width: 24px; height: 24px; padding: 0 6px;
          font-family: 'Orbitron', sans-serif; font-size: 0.62rem; font-weight: 700; letter-spacing: 0.06em;
          color: #eaf6ff; background: linear-gradient(180deg, #1a2748 0%, #0c1428 100%);
          border: 1px solid rgba(120, 170, 255, 0.34); border-bottom-width: 2px; border-radius: 6px;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.08);
        }
        .vr-howto kbd.hot { color: #051018; border-color: transparent; background: linear-gradient(180deg, #6fe9ff, #18d8ff); }
        .vr-howto-note {
          margin: 8px 0 2px 0; padding: 7px 9px; border-radius: 9px; font-size: 0.85rem;
          background: rgba(24, 216, 255, 0.08); border: 1px solid rgba(24, 216, 255, 0.22); color: #d6e6ff;
        }
        .vr-howto-sub {
          font-family: 'Orbitron', sans-serif; font-size: 0.6rem; letter-spacing: 0.2em; text-transform: uppercase;
          color: var(--vr-orange); margin: 10px 0 3px 0;
        }
        .vr-howto ol, .vr-howto ul { margin: 0; padding-left: 17px; }
        .vr-howto li { margin: 3px 0; }
        .vr-howto li::marker { color: var(--vr-cyan); font-weight: 700; }
        .vr-howto li b { color: #fff; font-weight: 700; }
        .vr-howto code {
          font-family: 'Orbitron', sans-serif; font-size: 0.74rem; letter-spacing: 0.08em;
          color: var(--vr-cyan); background: rgba(8, 14, 30, 0.8); padding: 1px 5px; border-radius: 5px;
        }

        /* ---------- Streamlit widget polish ---------- */
        label[data-testid="stWidgetLabel"] p {
          font-family: 'Rajdhani', sans-serif; font-weight: 700; font-size: 0.82rem;
          letter-spacing: 0.12em; text-transform: uppercase; color: #aeb9dc;
        }
        [data-testid="stSidebar"] [data-baseweb="input"],
        [data-testid="stSidebar"] [data-baseweb="select"] > div,
        [data-testid="stSidebar"] [data-baseweb="base-input"] {
          background: rgba(8, 12, 26, 0.82) !important;
          border-color: var(--vr-line) !important;
          border-radius: 10px !important;
        }
        [data-testid="stSidebar"] input { color: #fff !important; font-weight: 600; letter-spacing: 0.03em; }
        [data-testid="stSidebar"] [data-baseweb="select"] * { color: #e8edff; }
        [data-testid="stSidebar"] [data-testid="stSlider"] [data-baseweb="slider"] div[role="slider"] {
          background: var(--vr-cyan); box-shadow: 0 0 10px rgba(24, 216, 255, 0.6);
        }
        [data-testid="stSidebar"] .stButton > button {
          width: 100%; font-family: 'Orbitron', sans-serif; font-size: 0.72rem; letter-spacing: 0.14em;
          border-radius: 10px; border: 1px solid var(--vr-line); background: rgba(15, 22, 46, 0.9); color: #dfe7ff;
        }
        [data-testid="stSidebar"] .stButton > button:hover { border-color: var(--vr-cyan); color: #fff; }

        /* Component frame sits flush in the dashboard */
        iframe[title$="velocity_rush_game"] {
          border-radius: 18px; border: 1px solid var(--vr-line);
          box-shadow: 0 22px 60px rgba(0, 0, 0, 0.5);
          background: #05070f;
        }

        @media (max-width: 760px) {
          [data-testid="stMain"] .block-container { padding-left: 0.7rem; padding-right: 0.7rem; padding-top: 0.6rem; }
          .vr-hero { padding: 16px 16px; }
          .vr-stat { min-width: 96px; padding: 8px 11px; }
        }
        </style>
        """,
        unsafe_allow_html=True,
    )


# ---------------------------------------------------------------------------
# API helpers
# ---------------------------------------------------------------------------


def _http_json(url: str, timeout: float = 4.0) -> Any | None:
    request = Request(url, headers={"Accept": "application/json", "User-Agent": f"VelocityRush-UI/{APP_VERSION}"})
    try:
        with urlopen(request, timeout=timeout) as response:  # noqa: S310 - URL is operator/API configured
            if getattr(response, "status", 200) != 200:
                return None
            payload = response.read().decode("utf-8", errors="replace")
        return json.loads(payload)
    except (URLError, OSError, ValueError, TimeoutError):
        return None


@st.cache_data(ttl=25, show_spinner=False)
def load_config(api_base: str) -> dict[str, Any] | None:
    if not api_base:
        return None
    data = _http_json(f"{api_base}/api/config")
    return data if isinstance(data, dict) else None


@st.cache_data(ttl=4, show_spinner=False)
def load_health(api_base: str) -> dict[str, Any] | None:
    if not api_base:
        return None
    data = _http_json(f"{api_base}/api/health", timeout=2.5)
    return data if isinstance(data, dict) else None


def _secret_value(*names: str) -> str | None:
    """Read an optional value from st.secrets without exploding when unset."""
    try:
        secrets: Any = st.secrets
    except Exception:
        return None
    for name in names:
        try:
            value = secrets.get(name)
        except Exception:
            value = None
        if isinstance(value, str) and value.strip():
            return value.strip()
        # Also support [api] url = "..." tables in secrets.toml
        try:
            section = secrets.get(name.lower())
            if isinstance(section, Mapping):
                for key in ("url", "base_url", "api_url"):
                    inner = section.get(key)
                    if isinstance(inner, str) and inner.strip():
                        return inner.strip()
        except Exception:
            pass
    return None


def resolve_api_base() -> str:
    """Resolution order: env var → Streamlit secrets → browser Host header → localhost."""
    for env_name in ("VELOCITY_API_URL", "VELOCITY_API_BASE", "API_URL"):
        raw = os.environ.get(env_name, "").strip()
        if raw:
            normalized = normalize_base_url(raw)
            if normalized:
                return normalized

    secret = _secret_value("VELOCITY_API_URL", "VELOCITY_API_BASE", "API_URL", "api")
    if secret:
        normalized = normalize_base_url(secret)
        if normalized:
            return normalized

    host_header = ""
    try:
        headers = st.context.headers
        host_header = headers.get("Host") or headers.get("host") or ""
    except Exception:
        host_header = ""
    hostname = (urlparse(f"//{host_header}").hostname or "").strip()
    if hostname and hostname not in {"localhost", "127.0.0.1", "0.0.0.0", "::1"}:
        # LAN play: FastAPI listens on :8000 of the same machine as Streamlit.
        return f"http://{hostname}:8000"
    return "http://127.0.0.1:8000"


def _safe_hex(value: object, fallback: str = "#18d8ff") -> str:
    text = str(value or "").strip()
    return text if re.fullmatch(r"#[0-9a-fA-F]{3,8}", text) else fallback


def _esc(value: object) -> str:
    return html.escape(str(value), quote=True)


# Sidebar "How to Play" quick guide (kept in sync with the in-game How to Play page).
SIDEBAR_HOWTO_HTML = """
<div class="vr-howto">
  <div class="vr-howto-row"><span class="vr-keys"><kbd>W</kbd><kbd>↑</kbd></span><span>Accelerate</span></div>
  <div class="vr-howto-row"><span class="vr-keys"><kbd>S</kbd><kbd>↓</kbd></span><span>Brake / reverse</span></div>
  <div class="vr-howto-row"><span class="vr-keys"><kbd>A</kbd><kbd>D</kbd><kbd>←</kbd><kbd>→</kbd></span><span>Steer</span></div>
  <div class="vr-howto-row"><span class="vr-keys"><kbd class="hot">SPACE</kbd></span><span>Nitro boost</span></div>
  <div class="vr-howto-row"><span class="vr-keys"><kbd>ESC</kbd></span><span>Leave race</span></div>
  <div class="vr-howto-note"><b>Touch:</b> steer with ◀ ▶ and use the GAS, BRK and N2O pedals — multi-touch lets you steer, accelerate and boost at once.</div>
  <div class="vr-howto-note"><b>Mouse:</b> hold + drag the on-screen circle — left/right steers, ▲ up boosts, ▼ down brakes and the car accelerates while held. Hold it during the countdown to launch on GO. Toggle it in Settings → Driving.</div>
  <div class="vr-howto-sub">Quick start</div>
  <ol>
    <li><b>Practice vs AI</b> — you against five AI rivals. Laps and finishing position count on the leaderboard.</li>
    <li><b>Multiplayer 2–8</b> — host a room, share the invite link or room code, everyone readies up, then the host starts.</li>
    <li><b>Lights out</b> after a 3-second countdown. Complete all 12 sectors in order for a lap to count; points go 10·7·5·3·2·1.</li>
  </ol>
  <div class="vr-howto-sub">Winning edge</div>
  <ul>
    <li><b>Boost on straights</b> — nitro refills while you are not boosting.</li>
    <li><b>Brake early,</b> hit the apex, and stay on the asphalt: grass and walls scrub speed.</li>
    <li><b>Dropped connection?</b> Your seat is held for 25 seconds while the game reconnects.</li>
  </ul>
</div>
"""


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------


def main() -> None:
    st.set_page_config(
        page_title="Velocity Rush — Command Center",
        page_icon="🏁",
        layout="wide",
        initial_sidebar_state="expanded",
    )
    _inject_css()

    resolved_base = resolve_api_base()

    # ---- Sidebar: brand + connection override --------------------------------
    with st.sidebar:
        st.markdown(
            """
            <div class="vr-brand">
              <div class="vr-brand-mark">V</div>
              <div class="vr-brand-name">VELOCITY <span>RUSH</span></div>
            </div>
            """,
            unsafe_allow_html=True,
        )
        st.markdown('<div class="vr-section">Connection</div>', unsafe_allow_html=True)
        with st.expander("Race server", expanded=False):
            api_input = st.text_input(
                "Race server URL",
                value=resolved_base,
                key="vr_api_base",
                help="FastAPI service that runs the authoritative race loop. Override it here when Streamlit and the API are on different hosts.",
            )
            if st.button("↻ Reconnect & refresh data", key="vr_refresh"):
                load_config.clear()
                load_health.clear()
                st.rerun()
            st.caption("Set VELOCITY_API_URL to skip this step on hosted deployments.")

    api_base = normalize_base_url(api_input) or resolved_base

    cfg = load_config(api_base)
    health = load_health(api_base)
    online = bool(health and health.get("status") == "ok")

    cars: list[dict[str, Any]] = list((cfg or {}).get("cars") or FALLBACK_CARS)
    colors: list[dict[str, Any]] = list((cfg or {}).get("colors") or FALLBACK_COLORS)
    tracks: list[dict[str, Any]] = list((cfg or {}).get("tracks") or FALLBACK_TRACKS)
    limits: dict[str, Any] = dict((cfg or {}).get("limits") or {})
    defaults: dict[str, Any] = dict((cfg or {}).get("defaults") or DEFAULTS)

    car_ids = [str(c["id"]) for c in cars]
    color_ids = [str(c["id"]) for c in colors]
    track_ids = [str(t["id"]) for t in tracks]
    car_by_id = {str(c["id"]): c for c in cars}
    color_by_id = {str(c["id"]): c for c in colors}
    track_by_id = {str(t["id"]): t for t in tracks}

    min_laps = int(limits.get("min_laps", 1) or 1)
    max_laps = int(limits.get("max_laps", 5) or 5)
    max_laps = max(max_laps, min_laps)
    default_laps = max(min_laps, min(max_laps, int(defaults.get("laps", 3) or 3)))

    def _default_index(ids: list[str], preferred: object, fallback: str) -> int:
        pref = str(preferred or "")
        if pref in ids:
            return ids.index(pref)
        return ids.index(fallback) if fallback in ids else 0

    # ---- Sidebar: driver profile ---------------------------------------------
    with st.sidebar:
        st.markdown('<div class="vr-section">Driver profile</div>', unsafe_allow_html=True)
        name = st.text_input(
            "Driver name",
            value="Racer",
            max_chars=16,
            key="vr_name",
            help="2–16 characters. Shown on the grid, results and leaderboard.",
        )
        car_id = st.selectbox(
            "Machine",
            options=car_ids,
            index=_default_index(car_ids, st.session_state.get("vr_car"), str(defaults.get("car_id", DEFAULTS["car_id"]))),
            format_func=lambda cid: str(car_by_id.get(cid, {}).get("name", cid)),
            key="vr_car",
        )
        car_meta = car_by_id.get(car_id, {})
        if car_meta.get("tagline"):
            st.caption(str(car_meta["tagline"]))

        color_id = st.selectbox(
            "Livery",
            options=color_ids,
            index=_default_index(color_ids, st.session_state.get("vr_color"), str(defaults.get("color_id", DEFAULTS["color_id"]))),
            format_func=lambda cid: str(color_by_id.get(cid, {}).get("name", cid)),
            key="vr_color",
        )
        swatches = "".join(
            f'<span class="vr-swatch{" active" if str(c.get("id")) == color_id else ""}" '
            f'style="background:{_safe_hex(c.get("hex"))}" title="{_esc(c.get("name"))}"></span>'
            for c in colors
        )
        st.markdown(f'<div class="vr-swatches">{swatches}</div>', unsafe_allow_html=True)

        track_id = st.selectbox(
            "Circuit",
            options=track_ids,
            index=_default_index(track_ids, st.session_state.get("vr_track"), str(defaults.get("track_id", DEFAULTS["track_id"]))),
            format_func=lambda tid: f"{track_by_id.get(tid, {}).get('name', tid)} · {track_by_id.get(tid, {}).get('difficulty', '')}",
            key="vr_track",
        )
        track_meta = track_by_id.get(track_id, {})
        if track_meta.get("tagline"):
            st.caption(str(track_meta["tagline"]))

        laps = st.slider(
            "Practice laps",
            min_value=min_laps,
            max_value=max_laps,
            value=default_laps,
            step=1,
            key="vr_laps",
            help="Laps for solo practice and the default when you host a multiplayer room.",
        )

        st.markdown('<div class="vr-section">Audio</div>', unsafe_allow_html=True)
        sound = st.toggle("Engine & effects", value=True, key="vr_sound")
        volume = st.slider("Volume", 0, 100, 70, 5, key="vr_volume", disabled=not sound)

        st.markdown('<div class="vr-section">How to play</div>', unsafe_allow_html=True)
        with st.expander("🏁 How to Play — quick guide", expanded=True):
            st.markdown(SIDEBAR_HOWTO_HTML, unsafe_allow_html=True)

        st.divider()
        state_class = "online" if online else "offline"
        state_label = "SERVER ONLINE" if online else "SERVER OFFLINE"
        st.markdown(
            f'<span class="vr-pill {state_class}"><i></i>{state_label}</span>'
            f'<div style="margin-top:8px;color:#7d89ad;font-size:0.8rem;letter-spacing:0.04em;">'
            f"API <code style=\"color:#9fb4ff\">{_esc(api_base)}</code></div>",
            unsafe_allow_html=True,
        )
        if not online:
            st.caption("Start the race server (`python main.py`) or fix the Race server URL above.")

    # ---- Invitation from the page URL (?room=CODE) ---------------------------
    invite_code = ""
    try:
        raw_room = st.query_params.get("room", "")
        if isinstance(raw_room, (list, tuple)):
            raw_room = raw_room[0] if raw_room else ""
        invite_code = re.sub(r"[^A-Za-z0-9]", "", str(raw_room)).upper()[:6]
    except Exception:
        invite_code = ""

    # ---- Main: hero + live stats ---------------------------------------------
    mp = (health or {}).get("multiplayer") if isinstance(health, dict) else None
    mp = mp if isinstance(mp, dict) else {}
    players_online = int(mp.get("online_players", 0) or 0)
    rooms_open = int(mp.get("rooms", 0) or 0)
    active_races = int(mp.get("active_races", 0) or 0)
    total_races = int((health or {}).get("total_races", 0) or 0) if isinstance(health, dict) else 0
    if online:
        status_stat = '<div class="vr-stat ok"><b>ONLINE</b><span>Race server</span></div>'
    else:
        status_stat = '<div class="vr-stat down"><b>OFFLINE</b><span>Race server</span></div>'

    st.markdown(
        f"""
        <div class="vr-hero">
          <div>
            <div class="vr-eyebrow"><i></i> Live multiplayer command center</div>
            <div class="vr-title">VELOCITY <span>RUSH</span></div>
            <p class="vr-sub">Tune your profile here, then dive straight into the pit wall below — host a private room,
            share the invite link and go wheel-to-wheel with up to eight real drivers.</p>
          </div>
          <div class="vr-stats">
            {status_stat}
            <div class="vr-stat"><b>{players_online:02d}</b><span>Drivers online</span></div>
            <div class="vr-stat"><b>{rooms_open:02d}</b><span>Open rooms</span></div>
            <div class="vr-stat"><b>{active_races:02d}</b><span>Live races</span></div>
            <div class="vr-stat accent"><b>{total_races}</b><span>Races logged</span></div>
          </div>
        </div>
        """,
        unsafe_allow_html=True,
    )

    if invite_code:
        st.markdown(
            f'<div class="vr-invite">🏁 You have been invited to room <code>{_esc(invite_code)}</code> — '
            f"joining automatically below.</div>",
            unsafe_allow_html=True,
        )
    if not online:
        st.markdown(
            f'<div class="vr-offline">⚠ Race server unreachable at <code>{_esc(api_base)}</code>. '
            f"Start it with <code>python main.py</code> or update the Race server URL in the sidebar. "
            f"The game below will keep retrying.</div>",
            unsafe_allow_html=True,
        )

    # ---- The real-time game (Canvas inside a Streamlit custom component) -----
    profile = {
        "name": name,
        "carId": car_id,
        "colorId": color_id,
        "trackId": track_id,
        "laps": int(laps),
    }
    velocity_rush_game(
        api_base=api_base,
        profile=profile,
        sound=bool(sound),
        volume=round(float(volume) / 100.0, 2),
        invite_code=invite_code,
        key="velocity_rush_game",
    )

    st.markdown(
        """
        <div class="vr-foot">
          <b>How this page works:</b> Streamlit renders the dashboard shell and passes your driver profile into the
          embedded Canvas game. Real-time racing runs over WebSocket against the authoritative FastAPI race server —
          Streamlit is never in the 60 FPS loop. Prefer a pure full-screen client? Open <code>/game/</code> on the
          race server directly.
        </div>
        """,
        unsafe_allow_html=True,
    )


if __name__ == "__main__":
    main()
