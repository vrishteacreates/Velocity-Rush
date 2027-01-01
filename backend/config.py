"""Central configuration and URL helpers for the Velocity Rush backend."""

from __future__ import annotations

import os
import re
import sys
from typing import Mapping
from urllib.parse import urlsplit, urlunsplit

APP_NAME = "Velocity Rush"
APP_VERSION = "1.0.0"

# Networking / simulation constants
SIM_HZ = 60
SIM_DT = 1.0 / SIM_HZ
SNAPSHOT_HZ = 30
SNAPSHOT_INTERVAL = 1.0 / SNAPSHOT_HZ
COUNTDOWN_SECONDS = 3.0
FINISH_GRACE_SECONDS = 0.9  # delay after the winning human finishes
FINISH_WINDOW_SECONDS = 12.0  # multiplayer: max wait after first human finishes
LOBBY_RECONNECT_GRACE = 15.0
RACE_RECONNECT_GRACE = 25.0
FINISHED_RECONNECT_GRACE = 20.0
ROOM_IDLE_TIMEOUT = 30 * 60.0
ROOM_MAX_AGE = 3 * 60 * 60.0

# Lobby rules
MAX_HUMANS = 8
MAX_SOLO_BOTS = 5
MIN_MULTIPLAYER_HUMANS = 2
BOT_COUNT_SOLO = 5
MAX_MESSAGE_BYTES = 4096
MAX_INPUT_HZ = 45.0

ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ROOM_CODE_LENGTH = 6

_NAME_CLEAN_RE = re.compile(r"[^\w .\-]", re.UNICODE)
_MULTI_SPACE_RE = re.compile(r"\s+")


def normalize_name(raw: object, fallback: str = "Racer") -> str:
    """Sanitise a driver name. Keeps letters/digits/space/._- (Unicode safe)."""
    if not isinstance(raw, str):
        raw = fallback
    cleaned = _NAME_CLEAN_RE.sub("", raw)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip(" .-_")
    cleaned = cleaned[:16].strip()
    if len(cleaned) < 2:
        cleaned = fallback
    return cleaned


def normalize_room_code(raw: object) -> str:
    if not isinstance(raw, str):
        return ""
    cleaned = re.sub(r"[^A-Z0-9]", "", raw.upper())
    return cleaned[:12]


def env_flag(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def normalize_base_url(value: str | None) -> str | None:
    """Normalise a configured URL or bare Render hostname to an origin URL."""
    if not value:
        return None
    value = value.strip()
    if not value:
        return None
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.\-]*://", value):
        value = "https://" + value
    parts = urlsplit(value)
    scheme = parts.scheme.lower()
    if scheme == "ws":
        scheme = "http"
    elif scheme == "wss":
        scheme = "https"
    host = parts.hostname or ""
    if not host:
        return None
    port = parts.port
    if scheme == "https" and port == 443:
        port = None
    if scheme == "http" and port == 80:
        port = None
    netloc = host if port is None else f"{host}:{port}"
    path = parts.path.rstrip("/")
    return urlunsplit((scheme, netloc, path, "", ""))


def public_game_url(headers: Mapping[str, str], fallback_scheme: str = "http") -> str:
    """Resolve the public origin for invitation links.

    Priority:
      1. VELOCITY_PUBLIC_GAME_URL (explicit override, useful for custom domains)
      2. X-Forwarded-Proto / X-Forwarded-Host (Render and other reverse proxies)
      3. Host header (LAN / localhost access uses the address the browser used)
    """
    configured = normalize_base_url(os.environ.get("VELOCITY_PUBLIC_GAME_URL"))
    if configured:
        return configured
    lower = {str(k).lower(): v for k, v in headers.items()}
    proto = (lower.get("x-forwarded-proto") or fallback_scheme).split(",")[0].strip().lower()
    if proto in {"ws", "wss"}:
        proto = "https" if proto == "wss" else "http"
    if proto not in {"http", "https"}:
        proto = "http"
    host = (lower.get("x-forwarded-host") or lower.get("host") or "localhost:8000").split(",")[0].strip()
    if proto == "https":
        # Internal proxy ports are never user-facing on HTTPS deployments.
        if host.endswith(":443"):
            host = host[:-4]
    elif proto == "http" and host.endswith(":80"):
        host = host[:-3]
    return f"{proto}://{host}"


def cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ORIGINS", "*").strip()
    if raw == "*" or not raw:
        return ["*"]
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


def allowed_ws_origins() -> list[str] | None:
    """Optional WebSocket Origin allow-list via WS_ALLOWED_ORIGINS.

    Empty/* means allow all origins (needed for Streamlit Cloud/Render where
    the UI and API live on different subdomains).
    """
    raw = os.environ.get("WS_ALLOWED_ORIGINS", "*").strip()
    if raw in {"", "*"}:
        return None
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


def database_path() -> str:
    """SQLite location: VELOCITY_DB_PATH override, else per-user data for the
    packaged Windows app, else ``data/velocity_rush.db`` in the project folder."""
    configured = os.environ.get("VELOCITY_DB_PATH")
    if configured:
        return configured
    if getattr(sys, "frozen", False):
        from pathlib import Path

        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        root = Path(base) / "VelocityRush" if base else Path.home() / ".velocity_rush"
        return str(root / "data" / "velocity_rush.db")
    return "data/velocity_rush.db"
