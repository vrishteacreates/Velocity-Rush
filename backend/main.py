"""Velocity Rush FastAPI application.

Serves:
* JSON API (config, leaderboard, race history, health)
* WebSocket endpoint ``/ws`` for real-time lobby + racing
* The complete static Canvas game at ``/`` and ``/game``

Streamlit embeds the same Canvas frontend through a custom component and talks
to this service over HTTP/WebSocket. Run with::

    uvicorn backend.main:app --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Literal

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from database.db import Database, get_database
from game_engine.cars import CAR_CATALOG, COLOR_CATALOG, DEFAULT_CAR_ID, DEFAULT_COLOR_ID
from game_engine.race import DEFAULT_LAPS, MAX_LAPS, MAX_RACERS, MIN_LAPS
from game_engine.tracks import DEFAULT_TRACK_ID, TRACK_CATALOG
from multiplayer.manager import RoomManager

from .config import (
    APP_NAME,
    APP_VERSION,
    BOT_COUNT_SOLO,
    COUNTDOWN_SECONDS,
    MAX_HUMANS,
    SNAPSHOT_HZ,
    allowed_ws_origins,
    cors_origins,
    public_game_url,
)
from .schemas import (
    ConfigResponse,
    ErrorResponse,
    HealthResponse,
    HistoryResponse,
    LeaderboardResponse,
)

logger = logging.getLogger("velocity_rush.api")

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend" / "game"
ASSETS_DIR = ROOT_DIR / "assets"


def create_app(database: Database | None = None, manager: RoomManager | None = None) -> FastAPI:
    db = database or get_database()
    room_manager = manager or RoomManager(db)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        loop = asyncio.get_running_loop()
        previous_handler = loop.get_exception_handler()

        def _quiet_transport_noise(event_loop: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
            # Browsers routinely reset sockets when a tab reloads or closes; on
            # Windows asyncio logs those transport teardown resets as unhandled
            # callback exceptions. They are harmless, so keep the logs clean.
            exc = context.get("exception")
            if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
                return
            if previous_handler is not None:
                previous_handler(event_loop, context)
            else:
                event_loop.default_exception_handler(context)

        loop.set_exception_handler(_quiet_transport_noise)
        logger.info("Velocity Rush API %s ready (db=%s)", APP_VERSION, db.path)
        try:
            yield
        finally:
            await room_manager.shutdown()
            if loop.is_running():
                loop.set_exception_handler(previous_handler)

    app = FastAPI(
        title=f"{APP_NAME} API",
        version=APP_VERSION,
        description="Server-authoritative multiplayer racing API with WebSocket rooms.",
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
        lifespan=lifespan,
    )
    app.state.db = db
    app.state.manager = room_manager

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins(),
        allow_credentials=False,
        allow_methods=["GET", "OPTIONS"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def add_common_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        path = request.url.path
        if path == "/" or path.startswith("/game"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    # ------------------------------------------------------------------
    # HTTP API
    # ------------------------------------------------------------------
    @app.get("/api/health", response_model=HealthResponse, tags=["system"])
    @app.get("/health", response_model=HealthResponse, include_in_schema=False)
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "app": APP_NAME,
            "version": APP_VERSION,
            "server_time": time.time() * 1000.0,
            "multiplayer": room_manager.stats(),
            "total_races": db.total_races(),
        }

    @app.get("/api/config", response_model=ConfigResponse, tags=["game"])
    def game_config(request: Request) -> dict[str, Any]:
        return {
            "app": APP_NAME,
            "version": APP_VERSION,
            "cars": CAR_CATALOG,
            "colors": COLOR_CATALOG,
            "tracks": [track.to_public_dict() for track in TRACK_CATALOG.values()],
            "defaults": {
                "car_id": DEFAULT_CAR_ID,
                "color_id": DEFAULT_COLOR_ID,
                "track_id": DEFAULT_TRACK_ID,
                "laps": DEFAULT_LAPS,
                "name": "Racer",
            },
            "limits": {
                "min_laps": MIN_LAPS,
                "max_laps": MAX_LAPS,
                "max_players": MAX_RACERS,
                "max_humans": MAX_HUMANS,
                "solo_bots": BOT_COUNT_SOLO,
                "countdown_seconds": COUNTDOWN_SECONDS,
                "snapshot_hz": SNAPSHOT_HZ,
            },
            "public_game_url": public_game_url(request.headers, request.url.scheme),
        }

    @app.get("/api/leaderboard", response_model=LeaderboardResponse, tags=["leaderboard"])
    def leaderboard(
        limit: int = Query(25, ge=1, le=100),
        mode: Literal["solo", "multi"] | None = Query(None, description="Filter by solo or multiplayer races"),
        track: str | None = Query(None, description="Track id filter"),
    ) -> dict[str, Any]:
        track_id: str | None = None
        if track:
            if track not in TRACK_CATALOG:
                raise HTTPException(status_code=404, detail="Unknown track id")
            track_id = track
        entries = db.leaderboard(limit=limit, mode=mode, track_id=track_id)
        return {
            "entries": entries,
            "stats": db.stats(),
            "filters": {"mode": mode, "track": track_id},
            "generated_at": time.time() * 1000.0,
        }

    @app.get("/api/history", response_model=HistoryResponse, tags=["leaderboard"])
    def history(limit: int = Query(12, ge=1, le=50)) -> dict[str, Any]:
        return {"entries": db.history(limit=limit)}

    # ------------------------------------------------------------------
    # WebSocket endpoint
    # ------------------------------------------------------------------
    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket, token: str | None = Query(default=None, max_length=128)) -> None:
        allowed = allowed_ws_origins()
        if allowed is not None:
            origin = (websocket.headers.get("origin") or "").rstrip("/")
            if origin not in allowed:
                await websocket.close(code=1008)
                return
        await websocket.accept()
        base_url = public_game_url(websocket.headers, websocket.url.scheme, prefer_lan=True)
        conn = await room_manager.connect(websocket, token, base_url)
        try:
            while True:
                raw = await websocket.receive_text()
                await room_manager.handle_message(conn, raw)
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.exception("WebSocket loop ended unexpectedly")
        finally:
            await room_manager.disconnect(conn)

    # ------------------------------------------------------------------
    # Frontend + assets
    # ------------------------------------------------------------------
    @app.get("/", include_in_schema=False)
    def index(request: Request) -> RedirectResponse:
        # Relative asset URLs in index.html depend on the trailing-slash /game/
        # base path, so the root URL canonicalises there (query string kept so
        # invite links such as /?room=ABC123 still work).
        query = request.url.query
        target = "/game/" + (f"?{query}" if query else "")
        return RedirectResponse(target, status_code=307, headers={"Cache-Control": "no-cache"})

    if ASSETS_DIR.exists():
        app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")
    if FRONTEND_DIR.exists():
        app.mount("/game", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="game")

    return app


app = create_app()


def main() -> None:  # pragma: no cover - convenience entry point
    import uvicorn

    uvicorn.run("backend.main:app", host="0.0.0.0", port=8000, reload=False)


if __name__ == "__main__":  # pragma: no cover
    main()
