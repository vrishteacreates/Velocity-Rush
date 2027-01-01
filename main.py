"""Velocity Rush - unified local launcher.

Starts both services with one command::

    python main.py

    1. FastAPI + WebSocket game server (uvicorn)  -> http://localhost:8000
    2. Streamlit command center                  -> http://localhost:8501

The Streamlit dashboard embeds the 3D game as a custom component; the game
talks to the FastAPI server directly over HTTP/WebSocket. Both processes are
monitored and stopped together on Ctrl+C.

Desktop mode (``--desktop``; the default for the packaged Windows app) starts
the game server and opens the game in its own native window (WebView2 through
pywebview, with an Edge/Chrome app window and finally the default browser as
fallbacks). It does not need Streamlit.

Options::

    python main.py                      # web mode: game server + Streamlit + browser tab
    python main.py --desktop            # native desktop window running the game
    python main.py --web                # force web mode (default for packaged --web)
    python main.py --host 127.0.0.1     # localhost only (default binds 0.0.0.0 for LAN play)
    python main.py --api-only           # just the game server + /game/ client
    python main.py --ui-only            # just Streamlit (expects an API somewhere)
    python main.py --no-browser         # do not open a window / browser tab
    python main.py --api-port 8000 --ui-port 8501
"""

from __future__ import annotations

import argparse
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

# When packaged with PyInstaller, ``sys.frozen`` is set and bundled data lives
# under ``sys._MEIPASS`` (the ``_internal`` folder of the one-dir build).
IS_FROZEN = bool(getattr(sys, "frozen", False))
if IS_FROZEN:
    ROOT = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
else:
    ROOT = Path(__file__).resolve().parent
VENV_SCRIPTS = ROOT / ".venv" / "Scripts" if os.name == "nt" else ROOT / ".venv" / "bin"
# Working directory for the launcher and its worker processes. The bundle
# folder is treated as read-only, so a frozen build runs from the user profile.
WORK_DIR = Path.home() if IS_FROZEN else ROOT

# Windowed PyInstaller builds (console=False) start without stdio streams. All
# output is redirected to a log file so uvicorn/Streamlit worker processes and
# diagnostics keep working. A console build (or a dev run) leaves this False.
NO_CONSOLE = IS_FROZEN and sys.platform == "win32" and (sys.stdout is None or sys.stderr is None)
_LOG_STREAM: object | None = None
LOG_PATH: Path | None = None

# Theme mirrored from .streamlit/config.toml. The packaged app passes these as
# CLI flags because Streamlit only auto-discovers .streamlit/config.toml from
# the working directory (which is not the bundle directory for a frozen exe).
STREAMLIT_THEME_FLAGS = [
    "--theme.base", "dark",
    "--theme.primaryColor", "#ff7a1a",
    "--theme.backgroundColor", "#05070f",
    "--theme.secondaryBackgroundColor", "#0c1226",
    "--theme.textColor", "#e8edff",
    "--theme.font", "sans serif",
]


def _user_data_dir() -> Path:
    """Per-user folder for runtime state (packaged app): %LOCALAPPDATA%\\VelocityRush."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    return (Path(base) / "VelocityRush") if base else (Path.home() / ".velocity_rush")


def _setup_logging() -> None:
    """Give the windowed desktop build usable stdout/stderr by logging to a file."""
    global _LOG_STREAM, LOG_PATH
    if not NO_CONSOLE or _LOG_STREAM is not None:
        return
    try:
        log_dir = _user_data_dir() / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        path = log_dir / "velocity-rush.log"
        try:
            if path.exists() and path.stat().st_size > 2_000_000:
                path.unlink()
        except OSError:
            pass
        # Append: the launcher and its --api-worker / --ui-worker children all log here.
        stream = open(path, "a", encoding="utf-8", errors="replace", buffering=1)
        LOG_PATH = path
    except OSError:
        try:
            stream = open(os.devnull, "w", encoding="utf-8")
        except OSError:
            return
    _LOG_STREAM = stream
    sys.stdout = stream  # type: ignore[assignment]
    sys.stderr = stream  # type: ignore[assignment]


def _ensure_venv() -> None:
    """Re-exec with the project virtualenv's Python when it exists."""
    if IS_FROZEN or os.environ.get("VELOCITY_NO_REEXEC") == "1" or not VENV_SCRIPTS.exists():
        return
    venv_python = VENV_SCRIPTS / ("python.exe" if os.name == "nt" else "python")
    if not venv_python.exists():
        return
    try:
        same = Path(sys.executable).resolve() == venv_python.resolve()
    except OSError:
        same = False
    if same:
        return
    env = dict(os.environ)
    env["VELOCITY_NO_REEXEC"] = "1"
    if os.name == "nt":
        # os.execv on Windows does not replace the console process cleanly.
        raise SystemExit(subprocess.call([str(venv_python), *sys.argv], cwd=str(WORK_DIR), env=env))
    os.execve(str(venv_python), [str(venv_python), *sys.argv], env)


def _lan_ip() -> str | None:
    """Best-effort primary LAN address (no packets are actually sent)."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.settimeout(0.2)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    return None


def _wait_for_health(url: str, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urlopen(url, timeout=1.0) as resp:  # noqa: S310 - fixed localhost URL
                if getattr(resp, "status", 200) == 200:
                    resp.read(64)
                    return True
        except (URLError, OSError, ValueError):
            time.sleep(0.25)
    return False


def _spawn(cmd: list[str], env: dict[str, str]) -> subprocess.Popen[bytes]:
    """Start a child service in its own process group (Windows) so the whole
    tree, including the interpreter the venv stub launches, can be signalled."""
    kwargs: dict[str, object] = {"cwd": str(WORK_DIR), "env": env}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    if NO_CONSOLE and _LOG_STREAM is not None:
        # Windowed build: children have no inherited console handles, so point
        # their stdout/stderr at the launcher's log file.
        try:
            _LOG_STREAM.flush()  # type: ignore[union-attr]
        except (AttributeError, OSError, ValueError):
            pass
        kwargs["stdin"] = subprocess.DEVNULL
        kwargs["stdout"] = _LOG_STREAM
        kwargs["stderr"] = subprocess.STDOUT
    return subprocess.Popen(cmd, **kwargs)  # type: ignore[arg-type]


def _terminate(proc: subprocess.Popen[bytes] | None, name: str, grace: float = 6.0) -> None:
    if proc is None or proc.poll() is not None:
        return
    if os.name != "nt":
        proc.terminate()
        try:
            proc.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            print(f"[velocity-rush] {name} did not exit in time - forcing it closed.")
            try:
                proc.kill()
            except OSError:
                pass
        return

    # On Windows .venv\\Scripts\\python.exe is a launcher stub that runs the real
    # interpreter as a child process. TerminateProcess on the stub would leave
    # uvicorn/Streamlit running, so signal the child's process group instead:
    # CTRL_BREAK lets both shut down gracefully, then taskkill /T /F cleans up.
    signalled = False
    try:
        os.kill(proc.pid, signal.CTRL_BREAK_EVENT)
        signalled = True
    except (OSError, AttributeError):
        pass
    if signalled:
        try:
            proc.wait(timeout=grace)
            return
        except subprocess.TimeoutExpired:
            pass
    print(f"[velocity-rush] {name} did not exit in time - forcing it closed.")
    try:
        subprocess.run(
            ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        pass
    try:
        proc.wait(timeout=4)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            pass


def _open_browser(url: str, delay: float = 2.2) -> None:
    def _go() -> None:
        time.sleep(delay)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=_go, daemon=True, name="vr-open-browser").start()


# ---------------------------------------------------------------------------
# Desktop shell (native window + fallbacks)
# ---------------------------------------------------------------------------


class DesktopBridge:
    """JavaScript bridge exposed to the page as ``window.pywebview.api``."""

    def is_desktop(self) -> bool:
        return True

    def close_app(self) -> bool:
        """Close the native window; the launcher then stops the game server."""
        try:
            import webview

            for window in list(webview.windows):
                window.destroy()
        except Exception:
            pass
        return True


def _window_size(prefer_w: int, prefer_h: int) -> tuple[int, int]:
    """Clamp the preferred window size to the primary screen."""
    if os.name == "nt":
        try:
            import ctypes

            sw = int(ctypes.windll.user32.GetSystemMetrics(0))
            sh = int(ctypes.windll.user32.GetSystemMetrics(1))
            if sw > 0 and sh > 0:
                return max(960, min(prefer_w, int(sw * 0.92))), max(620, min(prefer_h, int(sh * 0.9)))
        except Exception:
            pass
    return prefer_w, prefer_h


def _webview2_available() -> bool:
    """True when the Microsoft Edge WebView2 runtime is installed."""
    if os.name != "nt" or os.environ.get("VELOCITY_NO_WEBVIEW") == "1":
        return False
    try:
        import winreg

        client = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
        for hive, prefix in (
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients"),
            (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\EdgeUpdate\Clients"),
        ):
            try:
                with winreg.OpenKey(hive, prefix + "\\" + client) as key:
                    version, _ = winreg.QueryValueEx(key, "pv")
                    if version and version != "0.0.0.0":
                        return True
            except OSError:
                continue
    except ImportError:
        pass
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
        if not base:
            continue
        try:
            if any((Path(base) / "Microsoft" / "EdgeWebView" / "Application").glob("*/msedgewebview2.exe")):
                return True
        except OSError:
            pass
    return False


def _browser_app_command(url: str) -> list[str] | None:
    """Edge/Chrome ``--app`` window command (fallback shell without WebView2)."""
    if os.name != "nt":
        return None
    candidates: list[Path] = []
    for env_key in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        base = os.environ.get(env_key)
        if not base:
            continue
        candidates.append(Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe")
        candidates.append(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
    exe = next((p for p in candidates if p.exists()), None)
    if exe is None:
        return None
    profile = _user_data_dir() / "app-window"
    try:
        profile.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return [
        str(exe),
        f"--app={url}",
        "--no-first-run",
        "--no-default-browser-check",
        "--window-size=1440,920",
        f"--user-data-dir={profile}",
    ]


def _watch_window(alive, window, state: dict[str, bool]) -> None:
    """Watcher thread started by pywebview: close the window if the server dies."""
    closed = getattr(getattr(window, "events", None), "closed", None)
    try:
        while not state["stop"]:
            if closed is not None:
                if closed.wait(0.4):
                    return
            else:
                time.sleep(0.4)
            if alive is not None and not alive():
                try:
                    window.destroy()
                except Exception:
                    pass
                return
    except Exception:
        pass


def _run_native_window(url: str, title: str, icon: Path | None = None, alive=None) -> bool:
    """Show *url* in a native WebView2 window via pywebview (blocks until closed)."""
    if not _webview2_available():
        return False
    try:
        import webview
    except Exception as exc:
        print(f"[velocity-rush] Native window unavailable ({exc}); using an app window instead.")
        return False
    width, height = _window_size(1480, 940)
    state = {"stop": False}
    try:
        storage = _user_data_dir() / "webview"
        storage.mkdir(parents=True, exist_ok=True)
        window = webview.create_window(
            title,
            url,
            js_api=DesktopBridge(),
            width=width,
            height=height,
            min_size=(960, 620),
            background_color="#05070f",
            text_select=False,
            confirm_close=False,
        )
        kwargs: dict[str, object] = {"private_mode": False, "storage_path": str(storage), "debug": False}
        if icon is not None and Path(icon).exists():
            kwargs["icon"] = str(icon)
        if alive is not None:
            kwargs["func"] = _watch_window
            kwargs["args"] = (alive, window, state)
        webview.start(**kwargs)
    except Exception as exc:
        print(f"[velocity-rush] Native window failed ({exc}); using an app window instead.")
        return False
    finally:
        state["stop"] = True
    return True


def _run_app_window(url: str, alive=None) -> bool:
    """Fallback desktop shell: Edge/Chrome in ``--app`` mode (no browser chrome)."""
    cmd = _browser_app_command(url)
    if cmd is None:
        return False
    kwargs: dict[str, object] = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    try:
        proc = subprocess.Popen(cmd, **kwargs)  # type: ignore[arg-type]
    except OSError as exc:
        print(f"[velocity-rush] Could not start the app window: {exc}")
        return False
    try:
        while proc.poll() is None:
            if alive is not None and not alive():
                _terminate(proc, "app window", grace=3.0)
                return True
            time.sleep(0.35)
    except KeyboardInterrupt:
        _terminate(proc, "app window", grace=3.0)
        raise
    return True


def _show_app_window(url: str, title: str, icon: Path | None = None, alive=None) -> bool:
    """Open *url* in a native window: pywebview/WebView2, then an Edge/Chrome app window."""
    if _run_native_window(url, title, icon, alive=alive):
        return True
    return _run_app_window(url, alive=alive)


def _worker_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--api-port", type=int, default=8000)
    parser.add_argument("--ui-port", type=int, default=8501)
    args, _ = parser.parse_known_args(argv)
    return args


def _run_api_worker(argv: list[str]) -> int:
    """Hidden worker mode: run the FastAPI game server inside this process.

    The frozen launcher spawns ``VelocityRush.exe --api-worker ...`` instead of
    ``python -m uvicorn ...`` so no Python install is needed on the target PC.
    """
    _setup_logging()
    args = _worker_args(argv)
    import uvicorn
    from backend.main import app

    uvicorn.run(
        app,
        host=args.host,
        port=args.api_port,
        log_level="info",
        loop="asyncio",
        http="h11",
        ws="websockets-sansio",  # same implementation uvicorn's "auto" picks in dev
        access_log=True,
    )
    return 0


def _run_ui_worker(argv: list[str]) -> int:
    """Hidden worker mode: run the Streamlit command center in this process."""
    _setup_logging()
    args = _worker_args(argv)
    import streamlit.web.cli as stcli

    sys.argv = [
        "streamlit",
        "run",
        str(ROOT / "streamlit_app.py"),
        "--server.address", args.host,
        "--server.port", str(args.ui_port),
        "--server.headless", "true",
        "--server.fileWatcherType", "none",
        "--browser.gatherUsageStats", "false",
        "--global.developmentMode", "false",
        "--client.toolbarMode", "minimal",
        "--client.showErrorDetails", "true",
        "--logger.level", "warning",
        *STREAMLIT_THEME_FLAGS,
    ]
    stcli.main()
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python main.py",
        description="Launch the Velocity Rush desktop app or the web command center.",
    )
    parser.add_argument("--host", default=os.environ.get("VELOCITY_HOST", "0.0.0.0"), help="Bind address for both services (default 0.0.0.0).")
    parser.add_argument("--api-port", type=int, default=int(os.environ.get("VELOCITY_API_PORT", "8000")), help="FastAPI port (default 8000).")
    parser.add_argument("--ui-port", type=int, default=int(os.environ.get("VELOCITY_UI_PORT", "8501")), help="Streamlit port (default 8501).")
    parser.add_argument("--desktop", action="store_true", help="Desktop app mode: game server + native game window (no Streamlit). Default for the packaged exe.")
    parser.add_argument("--web", action="store_true", help="Web mode: game server + Streamlit command center. Default for 'python main.py'.")
    parser.add_argument("--api-only", action="store_true", help="Run only the FastAPI game server (includes the /game/ client).")
    parser.add_argument("--ui-only", action="store_true", help="Run only the Streamlit command center.")
    parser.add_argument("--no-browser", action="store_true", help="Do not open a window or browser tab; only run the services.")
    return parser.parse_args(argv)


def resolve_mode(desktop: bool, web: bool, frozen: bool | None = None) -> str:
    """Choose the launcher mode: an explicit flag wins, else the packaged app is desktop and dev is web."""
    if desktop and web:
        raise ValueError("--desktop and --web are mutually exclusive")
    if desktop:
        return "desktop"
    if web:
        return "web"
    is_frozen = IS_FROZEN if frozen is None else frozen
    return "desktop" if is_frozen else "web"


def _icon_path() -> Path | None:
    icon = ROOT / "assets" / "velocity-rush.ico"
    return icon if icon.exists() else None


def _services_alive(procs: list[tuple[str, subprocess.Popen[bytes]]]) -> bool:
    return all(proc.poll() is None for _, proc in procs)


def main(argv: list[str] | None = None) -> int:
    _setup_logging()
    # Keep the banner/log lines visible even when stdout is redirected to a file.
    try:
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[union-attr]
    except (AttributeError, ValueError):
        pass
    args = parse_args(argv)
    if args.api_only and args.ui_only:
        print("[velocity-rush] --api-only and --ui-only are mutually exclusive.")
        return 2
    if args.desktop and args.web:
        print("[velocity-rush] --desktop and --web are mutually exclusive.")
        return 2
    mode = resolve_mode(args.desktop, args.web)
    desktop = mode == "desktop"
    if desktop and args.ui_only:
        print("[velocity-rush] --desktop starts the game server itself; it cannot be combined with --ui-only.")
        return 2

    os.chdir(WORK_DIR)
    env = dict(os.environ)
    env.setdefault("PYTHONUNBUFFERED", "1")
    env.setdefault("PYTHONIOENCODING", "utf-8")

    run_api = not args.ui_only
    run_ui = (not desktop) and not args.api_only
    loopback = args.host in {"127.0.0.1", "localhost", "::1"}
    connect_host = "127.0.0.1" if args.host in {"0.0.0.0", "::", ""} else args.host

    api_url = f"http://{connect_host}:{args.api_port}"
    ui_url = f"http://{connect_host}:{args.ui_port}"

    # Only pin VELOCITY_API_URL when the browser will also be on loopback.
    # When bound to 0.0.0.0 the Streamlit app derives the API host from the
    # browser's Host header, so LAN devices reach the right machine.
    if run_ui and loopback and not env.get("VELOCITY_API_URL"):
        env["VELOCITY_API_URL"] = api_url

    procs: list[tuple[str, subprocess.Popen[bytes]]] = []

    print("=" * 68)
    print("  VELOCITY RUSH - starting up")
    print("=" * 68)

    try:
        if run_api:
            if IS_FROZEN:
                api_cmd = [
                    sys.executable,
                    "--api-worker",
                    "--host",
                    args.host,
                    "--api-port",
                    str(args.api_port),
                ]
            else:
                api_cmd = [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "backend.main:app",
                    "--host",
                    args.host,
                    "--port",
                    str(args.api_port),
                ]
            print(f"[velocity-rush] Game server  -> {api_url}  (bind {args.host}:{args.api_port})")
            procs.append(("game server", _spawn(api_cmd, env)))

        if run_ui:
            ui_env = dict(env)
            if IS_FROZEN:
                ui_cmd = [
                    sys.executable,
                    "--ui-worker",
                    "--host",
                    args.host,
                    "--ui-port",
                    str(args.ui_port),
                ]
            else:
                ui_cmd = [
                    sys.executable,
                    "-m",
                    "streamlit",
                    "run",
                    str(ROOT / "streamlit_app.py"),
                    "--server.address",
                    args.host,
                    "--server.port",
                    str(args.ui_port),
                    "--server.headless",
                    "true",
                    "--browser.gatherUsageStats",
                    "false",
                ]
            print(f"[velocity-rush] Command center -> {ui_url}  (bind {args.host}:{args.ui_port})")
            procs.append(("streamlit ui", _spawn(ui_cmd, ui_env)))

        if run_api:
            print("[velocity-rush] Waiting for the game server to come online...")
            healthy = _wait_for_health(f"{api_url}/api/health", timeout=25.0)
            if healthy:
                print("[velocity-rush] Game server is healthy.")
            else:
                print("[velocity-rush] Game server did not answer /api/health yet - it may still be starting.")

        print("-" * 68)
        if run_api:
            print(f"  Standalone game : {api_url}/game/")
            print(f"  API docs        : {api_url}/api/docs")
            print(f"  Health          : {api_url}/api/health")
        if run_ui:
            print(f"  Command center  : {ui_url}/")
        if args.host in {"0.0.0.0", "::", ""}:
            ip = _lan_ip()
            if ip:
                print(f"  LAN (same Wi-Fi): http://{ip}:{args.ui_port}/  (UI)   http://{ip}:{args.api_port}/game/  (game)")
                print("                    If another device cannot connect, allow Python through Windows Firewall.")
        print("-" * 68)
        print("  Controls: W/Up gas | S/Down brake | A/D or Left/Right steer | Space nitro")
        print("            or hold + drag the on-screen mouse circle (no keyboard needed)")
        print("  Press Ctrl+C to stop the services" + (" (or close the window)." if desktop else "."))

        target_url = f"{api_url}/game/" if desktop else f"{ui_url}/"
        target_title = "Velocity Rush" if desktop else "Velocity Rush - Command Center"
        window_opened = False

        if not args.no_browser:
            if desktop or IS_FROZEN:
                # Native desktop window: WebView2 via pywebview, then an
                # Edge/Chrome app window, then the user's default browser.
                print(f"[velocity-rush] Opening desktop window -> {target_url}")
                if _show_app_window(target_url, target_title, icon=_icon_path(), alive=lambda: _services_alive(procs)):
                    window_opened = True
                else:
                    print("[velocity-rush] No native window available; opening the default browser instead.")
                    _open_browser(target_url, delay=0.2)
            else:
                _open_browser(target_url)

        # ---- supervise children ------------------------------------------
        # Keep ``procs`` intact: the ``finally`` block uses it to stop the
        # surviving service (and re-checks poll() so the dead one is skipped).
        exit_code = 0
        while procs and not window_opened:
            dead: tuple[str, int] | None = None
            for name, proc in procs:
                code = proc.poll()
                if code is not None:
                    dead = (name, code)
                    break
            if dead is not None:
                name, code = dead
                print(f"[velocity-rush] {name} exited with code {code}. Shutting down the other service.")
                exit_code = code if code != 0 else 1
                break
            time.sleep(0.35)
        if window_opened:
            # The window closed: either the user quit (stop the services) or a
            # service died and the watcher closed the window for us.
            print("[velocity-rush] Desktop window closed.")
            for name, proc in procs:
                code = proc.poll()
                if code is not None:
                    print(f"[velocity-rush] {name} exited with code {code}.")
                    exit_code = code if code != 0 else 1
                    break
    except KeyboardInterrupt:
        print("\n[velocity-rush] Shutdown requested - stopping services...")
        exit_code = 0
    finally:
        for name, proc in reversed(procs):
            _terminate(proc, name)
        print("[velocity-rush] All services stopped. See you on the grid!")
    return exit_code


def _raise_keyboard_interrupt(*_: object) -> None:
    raise KeyboardInterrupt


if __name__ == "__main__":
    # Hidden worker entry points used by the packaged (PyInstaller) launcher.
    if len(sys.argv) > 1 and sys.argv[1] in {"--api-worker", "--ui-worker"}:
        worker = _run_api_worker if sys.argv[1] == "--api-worker" else _run_ui_worker
        raise SystemExit(worker(sys.argv[2:]))
    if not IS_FROZEN:
        _ensure_venv()
    if os.name == "nt" and hasattr(signal, "SIGBREAK"):
        # Ctrl+Break (and programmatic CTRL_BREAK_EVENT) should shut down just
        # as gracefully as Ctrl+C instead of killing the launcher abruptly.
        signal.signal(signal.SIGBREAK, _raise_keyboard_interrupt)
    elif hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _raise_keyboard_interrupt)
    raise SystemExit(main())
