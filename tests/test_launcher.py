"""Launcher and packaged-app tests: DB location, CLI validation, frozen theme flags."""

from __future__ import annotations

import sys
import tomllib

import pytest

import main as launcher
from backend.config import database_path
from database.db import Database


def test_database_path_dev_default(monkeypatch):
    monkeypatch.delenv("VELOCITY_DB_PATH", raising=False)
    monkeypatch.delattr(sys, "frozen", raising=False)
    assert database_path() == "data/velocity_rush.db"


def test_database_path_env_override_wins_even_when_frozen(monkeypatch, tmp_path):
    target = tmp_path / "custom.db"
    monkeypatch.setenv("VELOCITY_DB_PATH", str(target))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert database_path() == str(target)


def test_database_path_frozen_uses_per_user_localappdata(monkeypatch, tmp_path):
    monkeypatch.delenv("VELOCITY_DB_PATH", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert database_path() == str(tmp_path / "VelocityRush" / "data" / "velocity_rush.db")


def test_database_default_uses_configured_path_when_frozen(monkeypatch, tmp_path):
    monkeypatch.delenv("VELOCITY_DB_PATH", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(sys, "frozen", True, raising=False)

    db = Database()  # no explicit path -> backend.config.database_path()

    expected = tmp_path / "VelocityRush" / "data" / "velocity_rush.db"
    assert db.path == str(expected)
    assert expected.exists()
    assert db.history() == []


def test_streamlit_theme_flags_mirror_config_toml():
    config = tomllib.loads((launcher.WORK_DIR / ".streamlit" / "config.toml").read_text(encoding="utf-8"))
    flags = launcher.STREAMLIT_THEME_FLAGS
    for key in ("base", "primaryColor", "backgroundColor", "secondaryBackgroundColor", "textColor", "font"):
        flag = f"--theme.{key}"
        assert flag in flags, flag
        assert flags[flags.index(flag) + 1] == str(config["theme"][key]), flag


def test_api_only_and_ui_only_are_mutually_exclusive(capsys):
    assert launcher.main(["--api-only", "--ui-only"]) == 2
    assert "mutually exclusive" in capsys.readouterr().out


def test_resolve_mode_defaults_to_desktop_only_when_frozen():
    assert launcher.resolve_mode(desktop=False, web=False, frozen=False) == "web"
    assert launcher.resolve_mode(desktop=False, web=False, frozen=True) == "desktop"
    assert launcher.resolve_mode(desktop=True, web=False, frozen=False) == "desktop"
    assert launcher.resolve_mode(desktop=False, web=True, frozen=True) == "web"
    with pytest.raises(ValueError):
        launcher.resolve_mode(desktop=True, web=True)


def test_parse_args_desktop_and_web_flags():
    assert launcher.parse_args([]).desktop is False
    assert launcher.parse_args([]).web is False
    assert launcher.parse_args(["--desktop"]).desktop is True
    assert launcher.parse_args(["--web"]).web is True


def test_desktop_and_web_are_mutually_exclusive(capsys):
    assert launcher.main(["--desktop", "--web"]) == 2
    assert "mutually exclusive" in capsys.readouterr().out


def test_desktop_mode_cannot_be_combined_with_ui_only(capsys):
    assert launcher.main(["--desktop", "--ui-only"]) == 2
    assert "--ui-only" in capsys.readouterr().out


def test_user_data_dir_uses_localappdata(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert launcher._user_data_dir() == tmp_path / "VelocityRush"


def test_windowed_logging_redirects_streams_to_log_file(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(launcher, "NO_CONSOLE", True)
    monkeypatch.setattr(launcher, "_LOG_STREAM", None)
    monkeypatch.setattr(launcher, "LOG_PATH", None)
    monkeypatch.setattr(sys, "stdout", sys.stdout)
    monkeypatch.setattr(sys, "stderr", sys.stderr)
    launcher._setup_logging()
    try:
        log = tmp_path / "VelocityRush" / "logs" / "velocity-rush.log"
        assert launcher.LOG_PATH == log
        assert sys.stdout is sys.stderr is launcher._LOG_STREAM
        print("velocity-rush-log-probe")
        sys.stdout.flush()
        assert "velocity-rush-log-probe" in log.read_text(encoding="utf-8")
    finally:
        stream = launcher._LOG_STREAM
        if stream is not None:
            stream.close()


class _FakeProc:
    def __init__(self, code: int | None):
        self.code = code

    def poll(self):
        return self.code


def test_services_alive_checks_every_child():
    assert launcher._services_alive([("game server", _FakeProc(None))])
    assert launcher._services_alive([("api", _FakeProc(None)), ("ui", _FakeProc(None))])
    assert not launcher._services_alive([("api", _FakeProc(None)), ("ui", _FakeProc(1))])


def test_watch_window_closes_window_when_service_dies(monkeypatch):
    class _NeverClosed:
        def wait(self, timeout=None):
            return False

    class _Events:
        closed = _NeverClosed()

    class _Window:
        events = _Events()

        def __init__(self):
            self.destroyed = False

        def destroy(self):
            self.destroyed = True

    win = _Window()
    launcher._watch_window(lambda: False, win, {"stop": False})
    assert win.destroyed

    # If the user already closed the window, the watcher leaves quietly.
    class _AlreadyClosed:
        def wait(self, timeout=None):
            return True

    class _Events2:
        closed = _AlreadyClosed()

    win2 = _Window()
    win2.events = _Events2()
    launcher._watch_window(lambda: True, win2, {"stop": False})
    assert not win2.destroyed


@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        (["--api-worker", "--host", "0.0.0.0", "--api-port", "8010"], {"host": "0.0.0.0", "api_port": 8010}),
        (["--ui-worker", "--ui-port", "8600"], {"host": "127.0.0.1", "ui_port": 8600}),
    ],
)
def test_worker_argument_parsing(argv, expected):
    args = launcher._worker_args(argv)
    for key, value in expected.items():
        assert getattr(args, key) == value
