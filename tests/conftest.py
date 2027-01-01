"""Shared pytest fixtures for Velocity Rush."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from database.db import Database  # noqa: E402


@pytest.fixture()
def db(tmp_path):
    """Isolated SQLite database per test."""
    return Database(tmp_path / "velocity_rush_test.db")


@pytest.fixture()
def app(db, monkeypatch):
    """Fresh FastAPI app wired to the temp DB with test-friendly timings."""
    import multiplayer.manager as manager_mod
    from backend.main import create_app

    # Keep real-time waits short so the WebSocket tests stay fast.
    monkeypatch.setattr(manager_mod, "COUNTDOWN_SECONDS", 0.2)
    monkeypatch.setattr(manager_mod, "FINISH_GRACE_SECONDS", 0.1)
    monkeypatch.setattr(manager_mod, "FINISH_WINDOW_SECONDS", 1.0)
    monkeypatch.setattr(manager_mod, "MAX_INPUT_HZ", 1000.0)
    return create_app(database=db)


@pytest.fixture()
def client(app):
    from fastapi.testclient import TestClient

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def manager(client):
    return client.app.state.manager


@pytest.fixture()
def game_db(client):
    return client.app.state.db
