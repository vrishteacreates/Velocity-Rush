# Velocity Rush

A complete, server-authoritative multiplayer arcade racing game for the browser, built with **Python, FastAPI, WebSockets, Streamlit, HTML/CSS/JavaScript + Canvas + Three.js and SQLite**.

Six cars, three neon-lit circuits, nitro boosts, AI opponents for solo practice, and private 2–8 player lobbies with shareable invite links — rendered from a **3D chase camera** (with an automatic 2D fallback) and wrapped in a premium dark neon-blue / purple / orange interface that works on desktop and mobile. Drive with the **keyboard, touch pedals, or the mouse alone** (hold + drag the on-screen steering circle). Ships as a **one-command Python launcher**, a **native desktop app** (its own window, no browser tabs or console), a **standalone Windows `.exe`** that needs no Python install, and a **standalone Android `.apk`** that runs the whole game offline on a phone.

---

## Table of contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Project structure](#project-structure)
4. [Quick start (Windows PowerShell)](#quick-start-windows-powershell)
5. [Standalone Windows app (.exe)](#standalone-windows-app-exe)
6. [Android app (.apk)](#android-app-apk)
7. [How to play](#how-to-play)
8. [Multiplayer walkthrough](#multiplayer-walkthrough)
9. [Playing on your LAN / Wi-Fi](#playing-on-your-lan--wi-fi)
10. [Deploying a public link](#deploying-a-public-link)
11. [Docker](#docker)
12. [Configuration reference](#configuration-reference)
13. [Game systems](#game-systems)
14. [WebSocket protocol](#websocket-protocol)
15. [SQLite, leaderboard & persistence](#sqlite-leaderboard--persistence)
16. [Testing](#testing)
17. [Troubleshooting](#troubleshooting)
18. [Artwork, fonts & licensing](#artwork-fonts--licensing)
19. [Known limits & ideas](#known-limits--ideas)

---

## Features

### Gameplay
- **6 cars** with distinct stats and handling profiles — GT, muscle, hypercar and EV styles, each built in 3D from procedural geometry (extruded body profile, glass canopy, spoilers, mirrors, steerable spoked wheels, underglow, nitro flames).
- **8 liveries** (Cryo Blue, Ultra Violet, Inferno Orange, Pink Venom, Acid Lime, Crimson Fury, Arctic White, Solar Gold) with per-colour paint, rims, underglow and nitro flames.
- **3 tracks** generated from spline control points and drawn as night-time circuits, wrapped in a 3D world with neon barrier ribbons, a start/finish gantry and a starfield:
  - `neon-harbor` — **Easy** (floodlit dockyard, wide sweepers)
  - `sunset-canyon` — **Medium** (desert ridge at dusk, flowing esses)
  - `midnight-circuit` — **Hard** (city circuit, tight technical corners)
- **3D chase camera** — Three.js r128 (vendored locally, no CDN) renders the world plane with the high-detail circuit artwork as its ground texture, 3D neon walls, low-poly cars, projected sparks/smoke, name tags, dynamic FOV, speed shake and a subtle roll into corners. A complete Canvas 2D renderer stays as an automatic fallback when WebGL or Three.js is unavailable.
- **3D hero showcase** — the home screen turntable spins the selected car and livery on a neon platform (falls back to the 2D vector hero without WebGL).
- **Arcade physics** — throttle, braking/reverse, speed-sensitive steering, **nitro boost** with regenerating tank, off-road drag, wall scraping, car-to-car collisions.
- **Fair lap validation** — 12 checkpoints per lap, wrong-way / reversing over the line never counts, best lap and last lap timing.
- **3–1–GO countdown**, live **speedometer**, position tower, lap counter, timers, minimap and sector progress, finish standings and results screen.
- **Synthesised audio** — engine tone that follows speed/throttle, tyre squeal off-road, nitro whoosh, impacts, countdown beeps, lap/finish stingers and UI clicks, all generated live with the Web Audio API (no audio downloads). Mute + volume in Settings.
- **Magic-link invites, reconnection and rematches** — refresh mid-race and your car is handed back to you on the same seat; host can kick drivers, start rematches (`Race Again`) or return everyone to the lobby.

### Modes
| Mode | Players | Notes |
| --- | --- | --- |
| **Single-player practice** | You + 5 AI drivers | Instant countdown, AI pack with individual skill and nitro bias, saved to the leaderboard. |
| **Multiplayer** | 2–8 humans | Create a room → 6-character code + clickable invite link → live lobby → ready up → host starts. Spectators are not supported (the grid is capped at 8 racers). |

### Interface
- Animated home screen with live server stats, neon logo, racing-themed backdrop and the 3D car showcase.
- Views: **Home, Multiplayer, Single-player, Garage, Tracks, Leaderboard, Settings, How to Play**.
- **Streamlit command center** (`http://localhost:8501`) — live server metrics, driver profile (name, car, colour, track, laps, sound), a **🏁 How to Play quick guide right in the sidebar**, and the full game embedded as a custom component.
- **Standalone web client** (`http://localhost:8000/game/`) — the same 3D-capable game served directly by FastAPI, no Streamlit required.
- **Mobile touch controls** — on-screen steering with multi-touch GAS, BRK and N2O pedals; responsive layout tested at 390×844 (the 3D chase camera pulls back and widens its FOV in portrait).
- **Mouse-only driving** — a translucent **steering circle** sits at the bottom-centre of the race HUD on desktop. Hold the left mouse button on it: the car accelerates automatically, dragging ◀ ▶ steers, pushing ▲ up fires nitro and pulling ▼ down brakes/reverses. Release to coast. No keyboard needed; toggle it in **Settings → Driving**.
- Keyboard: `W`/`↑` accelerate, `S`/`↓` brake / reverse, `A`/`←` and `D`/`→` steer, `Space` nitro, `Esc` leave race. A compact key-cap reminder (plus a mouse hint when the circle is enabled) shows during the 3-2-1 countdown.
- **Native desktop window** — the packaged app (and `python main.py --desktop`) opens the game in its own WebView2 window through **pywebview**: no browser tabs, no address bar and no console window. If the WebView2 runtime is missing it falls back to an Edge/Chrome app window, then to the default browser.
- **Android app (APK)** — a full-screen native Android app (WebView + embedded Python race server) that installs like any other app and plays completely offline: solo practice vs the 5 AI drivers, leaderboard, history and settings are stored on the phone.

### Engineering
- **Server-authoritative simulation** — clients send only five booleans; the 60 Hz game loop owns positions, speed, nitro, collisions, checkpoints, laps and results.
- **30 Hz snapshots + client interpolation** — smooth 60 FPS rendering with a 90 ms interpolation buffer and measured ping offset.
- **Resilient networking** — bounded per-connection queues (slow clients never stall a race), message-size limits, rate limiting, JSON validation errors, token-based seat reclaim, host migration.
- **SQLite persistence** — every finished race stored in `races` + `results`; leaderboard and history served over HTTP.
- **One-command launcher** (`main.py`) for local dev with a `--desktop` native-window mode and the classic `--web` Streamlit mode, **Dockerfile** for containers, **render.yaml** Blueprint for a free public deployment, and a **PyInstaller build** (`VelocityRush.spec` + `scripts/build_exe.ps1`) that produces a windowed Windows desktop app with the game server, Streamlit UI, 3D client, SQLite database layer and WebView2 bindings bundled together.

---

## Architecture

```
                 ┌──────────────────────────── browser ────────────────────────────┐
                 │  http://localhost:8501/  (Streamlit command center)             │
                 │  ┌──────────────────────────────────────────────────────────┐   │
                 │  │ sidebar profile · live stats · hero                       │   │
                 │  │ ┌──────────────────────────────────────────────────────┐ │   │
                 │  │ │ custom component iframe  →  frontend/game/ (SPA)     │ │   │
                 │  │ │  Three.js 3D renderer (+ 2D fallback) · UI panels   │ │   │
                 │  │ │  input · snapshot interpolation · Web Audio           │ │   │
                 │  │ └──────────────────────────────────────────────────────┘ │   │
                 │  └──────────────────────────────────────────────────────────┘   │
                 │  http://localhost:8000/game/  (same SPA, served by FastAPI)     │
                 └───────────────┬───────────────────────────────┬─────────────────┘
                                 │ HTTP  /api/*                  │ WebSocket /ws
                                 │ (config, leaderboard, history)│ (inputs ↑, snapshots/events ↓)
                 ┌───────────────▼───────────────────────────────▼─────────────────┐
                 │                     FastAPI  (backend/main.py)                   │
                 │  /api/health  /api/config  /api/leaderboard  /api/history        │
                 │  /api/docs    /ws  ──►  RoomManager  (multiplayer/manager.py)    │
                 │                           │  per-room asyncio loop, 60 Hz sim     │
                 │                           │  lobby → countdown → racing → finished│
                 │                           ▼                                      │
                 │               game_engine/  (Race, physics, AI, tracks, cars)    │
                 │                           │  on finish                           │
                 │                           ▼                                      │
                 │               database/db.py  ──►  SQLite (races, results)       │
                 └──────────────────────────────────────────────────────────────────┘
```

**Why Streamlit does not slow the race down**

Streamlit is fantastic for a live control room, but its script rerun model is wrong for 60 FPS loops. Velocity Rush therefore uses a split design:

1. `streamlit_app.py` runs once per interaction and renders the dashboard (profile widgets, server stats, hero). It never runs game logic.
2. The game itself is a static single-page app in `frontend/game/`, mounted through `frontend/component/` as a Streamlit custom component (`streamlit:render` / `componentReady` / `setFrameHeight` postMessage bridge). Changing the race or sending inputs triggers **zero** Streamlit reruns.
3. Inside the iframe, the SPA talks **directly** to the FastAPI server: REST for config/leaderboard/history and a WebSocket for the race. In Streamlit-embedded mode the API origin is passed in as a component argument (`apiBase`); in standalone `/game/` mode it is the page's own origin.
4. Everything security- or fairness-relevant happens in `multiplayer/manager.py` + `game_engine/`; the browser is only a renderer and input pad.

**Runtime model**

- `python main.py` (web mode) starts uvicorn (FastAPI + WebSocket) on `0.0.0.0:8000` and Streamlit on `0.0.0.0:8501`, waits for `/api/health`, prints the URLs (including LAN), opens the browser, and stops both services together on `Ctrl+C`. `python main.py --desktop` skips Streamlit and opens `http://127.0.0.1:8000/game/` in a native pywebview/WebView2 window instead; closing the window stops the game server. It automatically re-executes itself with `.venv`'s interpreter when one exists.
- The packaged `VelocityRush.exe` runs the exact same supervision loop in frozen mode, with **desktop mode as the default**: it re-launches itself with the hidden `--api-worker` flag (same executable, no Python needed), resolves bundled files from `sys._MEIPASS`, opens the game in a native window, and stores the database under `%LOCALAPPDATA%\VelocityRush\data\`. `VelocityRush.exe --web` additionally starts the Streamlit dashboard (`--ui-worker`) and shows it in the same native window; `--no-browser` runs the services headlessly.
- Each room runs its own asyncio task: fixed-timestep physics (`1/60 s`), 30 Hz snapshot broadcast, timer-driven transitions. Snapshots carry the server clock so clients can interpolate between the two most recent states.
- The game data (car/track catalogs, physics constants, AI) lives in `game_engine/` and is shared by the server simulation, the REST `/api/config` endpoint and the tests.

---

## Project structure

```
velocity rush (car racing game)/
├── main.py                     # Launcher: FastAPI + Streamlit, native desktop window (--desktop/--web), supervision, LAN URLs, frozen-exe workers
├── streamlit_app.py            # Streamlit command center (profile, live stats, sidebar How to Play, embedded game)
├── requirements.txt            # Runtime dependencies (incl. pywebview for the native desktop window)
├── requirements-dev.txt        # + pytest, httpx, playwright
├── requirements-build.txt      # + pyinstaller, pillow (for the .exe build)
├── VelocityRush.spec           # PyInstaller spec -> dist/VelocityRush/VelocityRush.exe
├── pytest.ini                  # Test discovery + warning filters
├── Dockerfile                  # Single image, SERVICE_MODE=all | api | ui
├── render.yaml                 # Render Blueprint: velocity-rush-api + velocity-rush-ui
├── .streamlit/config.toml      # Streamlit neon theme + headless server settings
├── .dockerignore / .gitignore
├── scripts/
│   ├── start.sh                # Container entrypoint (all / api / ui)
│   ├── build_exe.ps1           # Rebuilds the Windows app (icon + PyInstaller)
│   └── make_icon.py            # Generates assets/velocity-rush.ico with Pillow
├── dist/VelocityRush/          # Built standalone Windows app: VelocityRush.exe + _internal/ (gitignored, rebuildable)
├── dist/VelocityRush-1.0.0-android.apk   # Built Android app (gitignored, rebuildable with Gradle)
├── backend/
│   ├── config.py               # Constants, env helpers, URL resolution, name sanitising, database_path()
│   ├── main.py                 # FastAPI app: REST API, /ws endpoint, static mounts, / redirect
│   └── schemas.py              # Pydantic response models
├── game_engine/
│   ├── cars.py                 # 6 cars + 8 colours with stats
│   ├── tracks.py               # 3 spline tracks, projection, curvature, sectors
│   ├── physics.py              # Car state, input frame, per-tick physics, wall/off-road rules
│   ├── ai.py                   # AI driver brains + solo roster generation
│   └── race.py                 # Race orchestration: grid, checkpoints, laps, collisions, results
├── multiplayer/
│   └── manager.py              # Rooms, protocol, reconnection, host migration, snapshot loop
├── database/
│   └── db.py                   # SQLite schema + save_race / leaderboard / history / stats
├── frontend/
│   ├── component/__init__.py   # Streamlit custom-component declaration (velocity_rush_game)
│   └── game/                   # Static SPA (also the component's build dir)
│       ├── index.html, styles.css, favicon.svg
│       ├── vendor/three.min.js # Three.js r128 UMD (MIT) — vendored so the game works offline
│       ├── js/main.js          # App shell: config, navigation, profile, Streamlit + invite bridge
│       ├── js/game.js          # RaceController: phases, keyboard/touch input, HUD, results
│       ├── js/net.js           # REST + WebSocket client, reconnect, snapshot interpolation
│       ├── js/race-view.js     # Renderer facade: 3D when WebGL is available, automatic 2D fallback
│       ├── js/race-renderer.js # RaceRenderer2D: 60 FPS Canvas fallback renderer
│       ├── js/render3d/        # RaceRenderer3D, procedural car models (car-models.js), hero3d.js
│       ├── js/hero-stage.js    # 3D hero turntable with 2D fallback
│       ├── js/render/          # canvas, cars, tracks, stage (2D artwork + world textures)
│       ├── js/panels.js        # Garage, Tracks, Leaderboard, Settings, How to Play views
│       ├── js/ui.js            # Shared DOM helpers, toasts, modals
│       ├── js/audio.js         # Web Audio synth: engine, tyres, nitro, impacts, UI chimes
│       ├── js/config.js        # Storage keys, defaults, formatting helpers
│       └── js/streamlit.js     # postMessage bridge for Streamlit component mode
├── android/                    # Android app (WebView + Chaquopy Python server) -> VelocityRush-1.0.0-android.apk
│   ├── settings.gradle.kts, build.gradle.kts, gradle.properties
│   ├── gradlew, gradlew.bat, gradle/wrapper/   # Gradle 9.3.1 wrapper
│   └── app/
│       ├── build.gradle.kts    # AGP 9 + Chaquopy 17.2 config, source staging, debug-key release signing
│       └── src/main/
│           ├── AndroidManifest.xml
│           ├── java/.../MainActivity.java      # Splash, assets -> filesDir, Python.start + mobile_server, WebView, back handling
│           ├── python/mobile_server.py         # Embedded stdlib-only HTTP + WebSocket race server (also tested on desktop)
│           └── res/                            # strings, theme, launcher icons (mipmap-*/ic_launcher*.png)
├── assets/
│   ├── logo.svg, favicon.svg   # Original vector brand assets
│   ├── velocity-rush-256.png   # App icon source (also used for the Android launcher icons)
│   └── velocity-rush.ico       # Windows app icon (generated by scripts/make_icon.py)
├── data/                       # SQLite database for local dev runs (gitignored, auto-created)
└── tests/
    ├── conftest.py             # Isolated DB + app fixtures, fast test timings
    ├── test_engine.py          # Catalogs, tracks, physics, AI, race rules, snapshots
    ├── test_database.py        # Persistence, leaderboard aggregation, filters, stats
    ├── test_api.py             # REST endpoints, redirect, static assets, validation
    ├── test_launcher.py        # DB path resolution (dev/frozen), theme flags, CLI validation
    ├── test_multiplayer.py     # WebSocket lifecycle, reconnection, rematch, capacity, security
    ├── test_mobile_server.py   # Embedded APK server: HTTP API, static files/traversal, WebSocket race, origin allow-list, port fallback
    └── test_touch_layout.py    # HUD stacking order: touch pedals + mouse circle above the countdown overlay
```

---

## Quick start (Windows PowerShell)

> The folder name contains spaces and parentheses — always wrap paths in quotes.

**Prerequisites:** Python 3.12 (3.11+ works; the project was developed on 3.12.10). Git is only needed for GitHub/Render. A modern Chromium, Firefox or Safari browser (optional: Microsoft Edge WebView2 Runtime for the native desktop window — Windows 11 already has it, and the launcher falls back to an Edge/Chrome app window or the browser if it is missing). No Node.js or external services are required to play.

```powershell
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"

# 1. Create and activate a virtual environment (use `py -3.12` if `python` points elsewhere)
python -m venv .venv
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass   # only if activation is blocked
.\.venv\Scripts\Activate.ps1

# 2. Install runtime dependencies
python -m pip install --upgrade pip
pip install -r requirements.txt

# 3. Start everything — pick one:
python main.py --desktop          # native desktop window running the game (no Streamlit, no browser tab)
python main.py                    # web layout: Streamlit command center + game, opened in your browser
```

`python main.py` (web mode) prints the URLs, opens the command center in your default browser, and keeps both services alive until you press **Ctrl+C**. `python main.py --desktop` starts only the game server and opens the game in its own window; close the window to stop it.

| URL | What it is |
| --- | --- |
| `http://localhost:8501/` | **Streamlit command center** — profile, live stats, embedded game |
| `http://localhost:8000/game/` | **Standalone game** — the same SPA served directly by FastAPI |
| `http://localhost:8000/` | 307 redirect to `/game/` (preserves `?room=CODE` invite links) |
| `http://localhost:8000/api/docs` | Interactive Swagger docs for the REST API |
| `http://localhost:8000/api/health` | Health check (also aliased as `/health` for load balancers) |

Launcher options:

```powershell
python main.py --desktop            # native desktop window: game server + /game/ in a WebView2 window (no Streamlit)
python main.py --host 127.0.0.1     # localhost only (default is 0.0.0.0 so LAN devices can join)
python main.py --no-browser         # do not open a window or browser tab (just run the services)
python main.py --api-only           # just FastAPI + /game/ client
python main.py --ui-only            # just Streamlit (point it at an API with VELOCITY_API_URL)
python main.py --api-port 8000 --ui-port 8501
```

`--desktop` and `--web` choose the window layout (dev default is `--web`; the packaged `.exe` defaults to desktop). Both can be combined with `--host`, the ports, and `--no-browser`. If pywebview or WebView2 is not available, `--desktop` falls back to an Edge/Chrome `--app` window and then to your default browser. Set `VELOCITY_NO_WEBVIEW=1` to skip WebView2 and use the fallback directly.

> **No Python on the target PC?** A prebuilt standalone app is included at `dist\VelocityRush\VelocityRush.exe` — double-click it (or copy the whole `VelocityRush` folder anywhere) and the game server and 3D game open in their own desktop window. See [Standalone Windows app](#standalone-windows-app-exe).

If PowerShell refuses to run the activation script and you do not want to change execution policy, skip activation and call the venv interpreter directly — `main.py` re-executes itself inside `.venv` automatically:

```powershell
.\.venv\Scripts\python.exe main.py
```

### Run the two services manually (separate terminals)

Useful when debugging with reload or reading logs separately:

```powershell
# Terminal 1 — game server (API + WebSocket + standalone /game/)
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"
.\.venv\Scripts\Activate.ps1
python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

```powershell
# Terminal 2 — Streamlit command center
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"
.\.venv\Scripts\Activate.ps1
$env:VELOCITY_API_URL = "http://127.0.0.1:8000"
python -m streamlit run streamlit_app.py --server.port 8501
```

> On a LAN, leave `VELOCITY_API_URL` **unset** in Terminal 2 for `0.0.0.0` binding: the dashboard then derives the API host from the browser's `Host` header, so a phone opening `http://192.168.x.x:8501/` connects to `http://192.168.x.x:8000` instead of its own localhost.

---

## Standalone Windows app (.exe)

`dist\VelocityRush\VelocityRush.exe` is a self-contained **desktop app** for PCs **without Python**: it bundles the FastAPI game server, a native WebView2 window (pywebview + pythonnet), the Streamlit command center, the 3D/2D game client, the SQLite database layer and every dependency. It starts with **no console window** — just the game in its own native window.

> **Download without building:** grab the latest `VelocityRush-*-windows-x64.zip` from the [Releases page](https://github.com/vrishteacreates/Velocity-Rush/releases/latest), unzip it, keep the `VelocityRush` folder together and run `VelocityRush.exe`.

### Run it

1. Keep the **whole `dist\VelocityRush\` folder together** (`VelocityRush.exe` + `_internal\`). To move it to another PC or a USB stick, copy or zip the folder — the `.exe` alone will not start without `_internal\`.
2. Double-click **`VelocityRush.exe`**. The game server starts in a hidden worker and a native app window titled **Velocity Rush** opens on the game (`http://localhost:8000/game/`) — within a few seconds on later launches, and roughly 10–15 seconds on the very first launch while WebView2 prepares its profile. No browser tab, address bar or console window — close the window (or use **Settings → Quit desktop app**) to stop the server.
3. Want the Streamlit command center too? Run `VelocityRush.exe --web`: it starts both services and shows the dashboard (`http://localhost:8501/`) in the same native window, embedding the game as a component. Closing the window stops both services.

Flags (all can be combined with `--host`, `--api-port`, `--ui-port`, `--no-browser`):

```powershell
.\dist\VelocityRush\VelocityRush.exe                         # default: desktop window on /game/ (API only, no Streamlit)
.\dist\VelocityRush\VelocityRush.exe --web                   # desktop window on the Streamlit dashboard (API + Streamlit)
.\dist\VelocityRush\VelocityRush.exe --host 127.0.0.1        # localhost only (default binds 0.0.0.0 for LAN play)
.\dist\VelocityRush\VelocityRush.exe --no-browser            # headless: run the services, open no window
.\dist\VelocityRush\VelocityRush.exe --api-only              # just the game server + /game/ client (no window)
.\dist\VelocityRush\VelocityRush.exe --ui-only               # just the Streamlit dashboard (opens in a window unless --no-browser)
.\dist\VelocityRush\VelocityRush.exe --api-port 8010 --ui-port 8511
```

`--desktop` (default in the packaged app) and `--web` are mutually exclusive; `--desktop` cannot be combined with `--ui-only` because it runs the game server itself.

**Packaged-app specifics**

| Topic | Behaviour |
| --- | --- |
| Desktop window | WebView2 via pywebview (`private_mode=False`, persistent profile under `%LOCALAPPDATA%\VelocityRush\webview`, app icon, ~1480×940 clamped to the screen, minimum 960×620). Requires the **Microsoft Edge WebView2 Runtime** (preinstalled on Windows 11 and most Windows 10 PCs; the Evergreen Bootstrapper is a small download from Microsoft if missing). Without WebView2 or pywebview the launcher falls back to an **Edge/Chrome `--app` window** and then to the **default browser**; `VELOCITY_NO_WEBVIEW=1` forces the fallback. |
| Mouse-only play | The **steering circle** is on by default in the desktop window: hold the left mouse button on the circle at the bottom-centre of the race HUD (you can already hold it during the 3-2-1 countdown to launch on GO), steer by dragging left/right, push up for nitro, pull down to brake. No keyboard needed. |
| Database | `%LOCALAPPDATA%\VelocityRush\data\velocity_rush.db` (created on first launch; overridable with `VELOCITY_DB_PATH`). The bundle folder is treated as read-only, so the app never writes next to the `.exe`. |
| Logs | Windowed builds have no console, so the launcher, uvicorn access log and Streamlit banner are appended to **`%LOCALAPPDATA%\VelocityRush\logs\velocity-rush.log`** (rotated at launch once it exceeds ~2 MB). |
| Process model | The launcher re-runs *itself* with the hidden `--api-worker` (uvicorn in-process) and, in `--web` mode, `--ui-worker` (Streamlit CLI in-process) flags, so no Python install or `.venv` is needed. A watchdog closes the window if the game server dies; closing the window stops every worker (the windowed build has no console for Ctrl+C, so it force-closes lingering workers after a short grace period — the window disappears within a few seconds). A frozen headless run (`--no-browser`) has neither window nor console: stop it from Task Manager, or run the dev launcher (`python main.py`), where Ctrl+C shuts down cleanly. |
| Invite links / LAN | Identical to the Python launcher — the lobby shows a real clickable link. When the UI is opened on `127.0.0.1`/`localhost`, the link automatically uses this PC's LAN IPv4 address instead (port preserved), so friends on the same Wi-Fi can open it. Allow ports 8000/8501 in Windows Firewall (Private profile); set `VELOCITY_LAN_INVITES=0` to keep loopback links. |
| SmartScreen | The `.exe` is not code-signed, so Windows may show *"Windows protected your PC"* on another machine: **More info → Run anyway**. |
| Size / start-up | ~220 MB unpacked (about 2,500 files, mostly Streamlit and WebView2/.NET glue); the one-folder layout starts in seconds because nothing is extracted at launch. |
| WebGL | Uses the same 3D renderer as the web version; if WebGL/Three.js is unavailable the game silently falls back to the 2D renderer. |
| Quit button | When running inside the pywebview window, **Settings → Quit desktop app** closes the window and stops the server gracefully. |

### Build it yourself

```powershell
# one-time: install build tools into the project virtualenv (includes pywebview via requirements.txt)
.\.venv\Scripts\python.exe -m pip install -r requirements-build.txt

# regenerate the icon (scripts/make_icon.py) and run PyInstaller with VelocityRush.spec
powershell -ExecutionPolicy Bypass -File scripts\build_exe.ps1 -Clean
```

Output: `dist\VelocityRush\VelocityRush.exe` plus `dist\VelocityRush\_internal\` (about 1–3 minutes on this machine; allow a few minutes on a slower laptop). `scripts\make_icon.py` regenerates `assets\velocity-rush.ico` with Pillow; `pip install -r requirements-dev.txt` is enough to run the 56 tests, `requirements-build.txt` adds PyInstaller and Pillow. The Android APK is built separately with Gradle — see [Android app (.apk)](#android-app-apk).

How the frozen build finds things:

- `sys._MEIPASS` (the `_internal` folder) is the root: `frontend/game` → `frontend/game`, `assets` → `assets`, `streamlit_app.py`, `.streamlit/config.toml`, plus Streamlit's static bundle and package metadata collected by `VelocityRush.spec`.
- `main.py` skips the `.venv` re-exec and runs its working directory from the user profile; `backend.config.database_path()` switches to `%LOCALAPPDATA%\VelocityRush\data\velocity_rush.db`; `database.db.Database` uses that helper for its default path.
- The API worker is pinned to `loop=asyncio`, `http=h11`, `ws=websockets-sansio` (the same WebSocket implementation uvicorn's `auto` chooses in dev) and the spec collects uvicorn/websockets submodules and Streamlit's dynamic imports.
- The desktop window stack is bundled by `VelocityRush.spec`: `webview` + its `webview/lib` WebView2 interop DLLs and `WebView2Loader` runtimes (via pywebview's PyInstaller hook), `clr`/`pythonnet` (`Python.Runtime.dll` via `hook-clr`), `clr_loader` (`.NET Framework` loader DLLs via `hook-clr_loader`), `cffi`/`pycparser`, `proxy_tools` and `bottle`. `EXE(..., console=False)` makes it a windowed app; the launcher detects the missing stdio streams and redirects output to the log file, and passes the same log handle to its child workers.
- `--web --no-browser` (or `--no-browser` on a frozen build) runs the services without any window — handy for scripts, LAN hosting or automated tests. Under `--no-browser`, the API-only default in desktop mode means no Streamlit; add `--web` to start both.

---

## Android app (.apk)

`dist\VelocityRush-1.0.0-android.apk` (38.4 MB / 40,301,928 bytes, SHA-256 `f55a8086de0b4e63fdb1ae43296162465567b43c350408a469f3164b0a12a6b6`) is a **complete Android app**: no browser, no Python install and no internet connection needed. Everything — the 3D/2D game client, a Python race server (standard library only, running on the phone through Chaquopy), the physics/AI engine and the SQLite database — is embedded in the APK.

> **Download without building:** grab `VelocityRush-*-android.apk` from the [Releases page](https://github.com/vrishteacreates/Velocity-Rush/releases/latest).

### Install it

1. Copy `VelocityRush-1.0.0-android.apk` to the phone (or download it directly on the phone).
2. Tap it. The first time, Android asks permission to install from this source — allow **Install unknown apps** for the file manager / browser, then tap **Install**. Google Play Protect may show *"unsafe app blocked"* for apps installed outside the Play Store: tap **More details → Install anyway** (the APK is signed with a debug key, not a Play Store key).
3. Launch **Velocity Rush** from the app drawer. The splash screen shows `VELOCITY RUSH` / `STARTING RACE SERVER...` for a moment while the embedded server boots, then the game opens.

Requirements: **Android 7.0+ (API 24+)**, ~40 MB storage; native runtimes for **arm64-v8a** (most phones) and **x86_64** (emulators / x86 tablets). Verified on an Android 17 (API 37) x86_64 emulator.

### What works on the phone

| Feature | On-device behaviour |
| --- | --- |
| Solo practice | **Full offline play** — practice vs the 5 AI drivers on all 3 tracks, 1–5 laps, with the on-screen touch pedals (steering ◀ ▶, GAS, BRK, N2O), the 3D renderer with automatic 2D fallback, and synthesised sound. |
| Controls | Touch pedals (multi-touch). Press and hold `GAS` during the 3-2-1 countdown and the car launches the instant it says GO. The mouse steering circle is hidden on phones. |
| Leaderboard, history, stats | Stored in a private SQLite database on the phone (`/data/user/0/com.vrishteacreates.velocityrush/files/velocity_rush.db`) and shown in the Leaderboard tab. |
| Settings & profile | Driver name, car, colour, track, laps, graphics quality, sound and volume are remembered on the device. |
| Multiplayer | **Same-Wi-Fi multiplayer works out of the box**: the embedded server listens on all interfaces, and the lobby shows a clickable LAN invite link (e.g. `http://192.168.1.42:47821/?room=CODE`) plus the 6-character code. Friends on the same Wi-Fi tap the link — it opens the host phone's game in their browser and auto-joins — or paste the link into **ROOM CODE**. The host must keep the app open. For different networks use a hosted server (see [Deploying a public link](#deploying-a-public-link)); solo practice stays fully offline. |
| Portrait & full screen | The app is locked to portrait, runs edge-to-edge full screen with the status bar hidden and keeps the screen awake while playing. |
| Back button | **Back** navigates back a step or asks *"Leave Velocity Rush?"* — confirming closes the app and stops the embedded server. |

**How it works:** `MainActivity` (Java) shows the splash, copies the bundled web client from the APK assets to app storage, starts the embedded Python server (`mobile_server.py`, Chaquopy 17.2 / Python 3.12 — a dependency-free HTTP + RFC 6455 WebSocket server that reuses `backend/config.py`, `database/db.py`, `game_engine/` and `multiplayer/manager.py`) on a fixed port (`0.0.0.0:47821` so Wi-Fi guests can reach it), then points a full-screen `WebView` at `http://127.0.0.1:<port>/game/`. The game talks to that server exactly as it talks to FastAPI: REST for config/leaderboard/history and a WebSocket for the race. Invite links generated from loopback requests are rewritten to the phone's LAN IPv4 address, and `shouldOverrideUrlLoading` keeps the app's own server inside the WebView while sending foreign links to the browser. No FastAPI, uvicorn, pydantic or pip packages are shipped; the runtime is just the Android framework, Python's standard library and the shared game code.

### Build it yourself

Prerequisites: **Android Studio** (Android SDK Platform 36 and Build-Tools 36, plus an emulator or a phone with USB debugging) with its bundled JDK, **Python 3.12** (Chaquopy reads the interpreter from the project's `.venv`), and the Gradle wrapper committed in `android\`.

```powershell
# 1. Desktop sanity check of the embedded server + shared tests (56 tests)
.\.venv\Scripts\python.exe -m pytest

# 2. Build the APK (release is signed with the debug key so it installs directly)
cd android
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"   # Android Studio's bundled JDK
.\gradlew.bat :app:assembleRelease --console=plain
# -> android\app\build\outputs\apk\release\app-release.apk

# 3. Install on a connected phone or emulator
adb install -r app\build\outputs\apk\release\app-release.apk
```

Copy `app\build\outputs\apk\release\app-release.apk` to `dist\VelocityRush-1.0.0-android.apk` to match the published file.

What the build does (`android/app/build.gradle.kts`):

- `syncPythonSources` stages only the stdlib-only modules the phone needs (`backend/__init__.py` + `config.py`, `database/*.py`, `game_engine/*.py`, `multiplayer/*.py`) into `android/app/build/generated/vrPython/<package>/`; `mobile_server.py` lives in `android/app/src/main/python/`. Chaquopy compiles them into the APK's Python runtime for each ABI (arm64-v8a, x86_64).
- `assets.directories.add("../../frontend/game")` bundles the SPA as the APK asset root; `MainActivity.copyAssetTree` copies it to app storage at launch.
- `minSdk 24`, `targetSdk 34`, `compileSdk 36`, AGP 9.0.1, Gradle 9.3.1, Chaquopy 17.2.0.
- Release signing: `signingConfig = signingConfigs.getByName("debug")` — the release APK is signed with the standard debug key so it installs on any phone without a keystore. For Play Store distribution, replace it with your own release keystore.
- Launcher icons: `res/mipmap-{mdpi..xxxhdpi}/ic_launcher*.png`, generated from `assets/velocity-rush-256.png`.

> Building on another machine: install Android Studio with SDK 36, point `JAVA_HOME` at its `jbr` folder (or set `org.gradle.java.home` in `android/gradle.properties`), and make sure `py -3.12` (or the project's `.venv`) is available for Chaquopy. `android/local.properties` (the SDK path) is machine-specific and gitignored.

---

## How to play

> The same guide is always one glance away **inside the app**: the Streamlit sidebar has a **🏁 How to Play — quick guide** panel (controls, touch pads, mouse circle, quick start, winning tips), the game's **How to Play** tab has the illustrated briefing (keyboard, mouse, touch, race flow and race craft cards), and a slim key-cap reminder — plus a mouse hint when the steering circle is on — appears under the 3-2-1 countdown lights at the start of every race.

| Action | Keyboard | Mouse (steering circle) | Touch |
| --- | --- | --- | --- |
| Accelerate | `W` or `↑` | Hold the left button on the circle (auto-throttle) | `GAS` pedal (right thumb) |
| Brake / reverse | `S` or `↓` | Hold and pull **▼ down** | `BRK` pedal |
| Steer left / right | `A` / `D` or `←` / `→` | Hold and drag **◀ left / right ▶** | `◀` `▶` buttons (left thumb) |
| Nitro boost | `Space` | Hold and push **▲ up** | `N2O` pedal |
| Leave race | `Esc` | Release the mouse, then `✕` button (top-left) | `✕` button (top-left) |

**Mouse-only driving (no keyboard needed).** During any race on a desktop/laptop a translucent **steering circle** sits at the bottom-centre of the HUD (the How to Play tab shows a preview, and the countdown reminds you). Press and **hold the left mouse button on the circle**: the car accelerates on its own while you hold. Still holding, drag the pointer:

- **Left / right** of centre steers in that direction (the arrows light up cyan and the knob follows your pointer; steering stays active while you keep holding, even outside the circle).
- **Push up** past the upper zone for **nitro** (the circle turns orange and shows `▲ NITRO`).
- **Pull down** into the lower zone to **brake**, then reverse (the circle turns red and shows `▼ BRAKE`).

You can already press and hold the circle during the 3-2-1 countdown: it floats above the countdown overlay and lights up while you hold it, and the car launches the instant the lights go out (the same head start as holding `W`). Let go of the button (or move focus away from the window) and the car coasts with all inputs released. Keyboard keys keep working alongside the mouse at any time; the mouse circle never blocks the HUD. On phones/tablets the circle is hidden automatically and the touch pedals take over. Turn it off or back on in **Settings → Driving → Mouse steering circle** (saved on this device; on by default on desktop and in the desktop app).

Touch controls are multi-touch: steer with the left thumb while holding `GAS` and tapping `N2O` with the right.

**Tips**

- Nitro refills over time while you are not boosting (and faster when you drive cleanly); it drains fast, so save it for straights.
- Brake early, turn in, and get back on the throttle at the apex. Going off the road onto grass/sand caps your speed; scraping a wall costs speed and throws sparks.
- You must pass through all 12 sectors in order for a lap to count — cutting the course or reversing over the start line does nothing.
- Cars bump each other — nudge rivals wide on corner entry, but don't lose your line.
- Race length is selectable from 1–5 laps (default 3 in both modes). Points go to P1–P6: 10·7·5·3·2·1.

**Solo practice:** choose your car and track in the dashboard or in the game's Single-player tab, then hit **Start Practice**. After the 3-second countdown you race five AI drivers with individual skill levels. Results and finishing position are saved to the leaderboard like any other race.

**Garage / Tracks:** compare the six cars' speed, acceleration, handling and nitro stats, preview each circuit's layout, length and difficulty.

**Leaderboard:** global standings with filters for mode and track, plus fastest-lap and recent-race history.

---

## Multiplayer walkthrough

1. **Create a room** — open the game (`http://localhost:8501/` or `/game/`), go to **Multiplayer**, pick car/colour and press **Create Room**. You become the host and get a 6-character room code such as `K7M2QX`.
2. **Share the invite** — the lobby shows the **invite link** as a real clickable link (`http://<host>:8501/?room=K7M2QX` via Streamlit, or `http://<host>:8000/?room=K7M2QX` standalone; localhost links are automatically rewritten to the host's LAN address). Press **COPY LINK** / **SHARE**, or let friends paste the whole link into **ROOM CODE** — both open the host's game and auto-join. Clicking your own link while already seated just reminds you to share it instead of reloading onto a second origin (no duplicate ghost player).
3. **Lobby** — everyone sees the live driver list (car, colour, ready state, host crown, connection dot). Each driver presses **Ready**. The host chooses the track and lap count (1–5) and can remove drivers with the kick button.
4. **Start** — the host's **Start Race** button unlocks once at least two drivers are connected and *everyone* is ready. The server runs a 3-2-1 countdown for all clients, then flips to racing.
5. **Race** — positions, lap times, nitro and collisions are computed on the server; everyone receives the same snapshots. If you refresh or lose connection mid-race, your seat is held (25 s grace) and the car is handed back to you when you return; until then it coasts without input.
6. **Finish** — when the first human crosses the line the others get a 12-second finish window (shown as a banner). Everyone who finishes is classified; the race is saved once.
7. **Results** — full standings with times, best laps and points. The **host** can press **Race Again** (everyone still connected goes straight to a new countdown) or **Return to Lobby** (ready states reset). The host role automatically transfers to the next connected driver if the host leaves or disconnects past the grace window.

**Rules enforced by the server**

- 2–8 connected humans to start; a 9th joiner gets “room full”. Names are sanitised (max 16 chars, markup removed) and must be unique per room (case-insensitive).
- Only the host can change track/laps, start, kick, request a rematch or return to the lobby.
- Joining is refused while a race is counting down or running; kicked drivers can rejoin with the room code.
- Lobby seats are held for 15 s after a disconnect; finished-race seats for 20 s.

---

## Playing on your LAN / Wi-Fi

`python main.py` binds both services to `0.0.0.0` and prints your LAN addresses, for example:

```
  LAN (same Wi-Fi): http://192.168.1.20:8501/  (UI)   http://192.168.1.20:8000/game/  (game)
```

1. Keep the PC running the launcher; put phones/tablets/laptops on the **same Wi-Fi**.
2. Open `http://192.168.1.20:8501/` on the other device (or `http://192.168.1.20:8000/game/` for the standalone client). The host's invite links automatically use this LAN address: the server builds them from the request `Host` header and, when the host is browsing on `localhost`/`127.0.0.1` (desktop app, APK WebView or local browser), rewrites the loopback host to the machine's LAN IPv4 address. Click the link or paste it into **ROOM CODE** on the other device.
3. **Windows Firewall** — the first run usually shows a prompt; tick *Private networks* and allow. If another device still cannot connect, add a rule from an elevated PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Velocity Rush (LAN)" -Direction Inbound -Protocol TCP -LocalPort 8000,8501 -Action Allow -Profile Private
```

4. Touch devices automatically get on-screen controls and a mobile layout.
5. To restrict to localhost again, run `python main.py --host 127.0.0.1`.

---

## Deploying a public link

The repo ships with `render.yaml`, a **Render Blueprint** that creates two free Python web services:

| Service | Start command | What it does |
| --- | --- | --- |
| `velocity-rush-api` | `uvicorn backend.main:app --host 0.0.0.0 --port $PORT` | FastAPI + WebSocket race server, SQLite, standalone `/game/` client. Health: `/api/health` |
| `velocity-rush-ui` | `streamlit run streamlit_app.py --server.port $PORT --server.address 0.0.0.0 --server.headless true --browser.gatherUsageStats false` | Streamlit command center; embeds the game component and forwards `?room=CODE` invites. Health: `/_stcore/health` |

They find each other automatically through Render's `RENDER_EXTERNAL_URL`:

- `velocity-rush-api` gets `VELOCITY_PUBLIC_GAME_URL = <velocity-rush-ui URL>` → invite links point at `https://<ui>/?room=CODE`.
- `velocity-rush-ui` gets `VELOCITY_API_URL = <velocity-rush-api URL>` → the dashboard and the embedded iframe call the API over HTTPS; the browser upgrades to `wss://` automatically because the page is served over HTTPS.

### 1. Push the project to GitHub

The folder is not a git repository yet. Create an empty repository on GitHub (no README, no .gitignore), then:

```powershell
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"

git init
git add .
git commit -m "Velocity Rush: multiplayer racing game (FastAPI + Streamlit + Canvas)"

# Option A: GitHub CLI (creates the repo and pushes in one go)
gh repo create velocity-rush --public --source . --remote origin --push

# Option B: with a repository you created on github.com
git branch -M main
git remote add origin https://github.com/<your-username>/velocity-rush.git
git push -u origin main
```

`.gitignore` already excludes `.venv/`, `data/`, `*.db`, logs, `.streamlit/secrets.toml` and caches, so only source files are pushed. `.dockerignore` keeps the Docker build context small.

### 2. Deploy with Render Blueprint

1. Sign in at [render.com](https://render.com) → **New +** → **Blueprint**.
2. Pick your GitHub repository. Render reads `render.yaml` and shows `velocity-rush-api` and `velocity-rush-ui` (both **Free**, region `oregon`).
3. Click **Apply**. The first build takes a few minutes (pip install of FastAPI, uvicorn, websockets and Streamlit).
4. When both services show **Live**, open `https://velocity-rush-ui.onrender.com` — that is your public link. The API is at `https://velocity-rush-api.onrender.com` (Swagger at `/api/docs`, standalone client at `/game/`).
5. Create a room and copy the invite link — it will look like `https://velocity-rush-ui.onrender.com/?room=ABC234`. Anyone opening it in a browser joins straight into that lobby.

**Custom domains:** set `VELOCITY_PUBLIC_GAME_URL` on the API service to your UI domain (e.g. `https://play.yourdomain.com`) and `VELOCITY_API_URL` on the UI service to your API domain, then add the domains in Render and re-deploy. Bare hostnames are accepted and normalised to `https://`.

**Same-origin option:** if you prefer invite links to point straight at the standalone client, set `VELOCITY_PUBLIC_GAME_URL` to the API service's URL instead (or remove it and let Render's `X-Forwarded-Host` fill it in). Both invite formats (`/?room=CODE` and `/game/?room=CODE`) are handled by the SPA and by `streamlit_app.py`.

### Free-tier caveats (read this)

- **Spin-down:** free web services sleep after ~15 minutes without traffic. The first visit then takes 30–60 seconds to wake the service (and the dashboard may show a loading spinner until the API responds). During that time active races are lost because rooms live in server memory.
- **Ephemeral SQLite:** the free plan has no persistent disk. `data/velocity_rush.db` survives restarts of the same instance, but is **reset** whenever Render redeploys, restarts or spins down the service. The leaderboard and history therefore reset on free hosting.
- **Instance hours:** the free plan includes 750 instance-hours per month per account; two always-on services can exhaust that before month end, after which they are suspended until the next month.
- **Keeping data long-term:** attach a Render **persistent disk** (paid) mounted at e.g. `/var/data`, set `VELOCITY_DB_PATH=/var/data/velocity_rush.db`, and keep the service on an always-on plan; or replace `database/db.py` with a managed Postgres/MySQL/Redis-backed store. The storage layer is isolated in `database/db.py` on purpose.
- **One instance only:** rooms are in-process; do not scale the API service beyond a single instance/worker without adding a shared message bus.

### Alternative hosting layouts

- **Single Render Docker service (game only):** deploy the repo as a Docker web service with env `SERVICE_MODE=api`. The image then runs only FastAPI on `$PORT`, serving the API and the standalone `/game/` client. Invite links use `X-Forwarded-Host`, so they point at the same service. You lose the Streamlit dashboard, but multiplayer works with one service.
- **Streamlit Community Cloud + Render API:** deploy `streamlit_app.py` on Streamlit Cloud with secrets `VELOCITY_API_URL = "https://<your-api>.onrender.com"` (also supported: `[api] url = "..."`), while the API runs on Render (e.g. as the `SERVICE_MODE=api` Docker service or the Python service above). Community Cloud also sleeps on inactivity.
- **VPS / home server:** `uvicorn backend.main:app --host 0.0.0.0 --port 8000` behind a TLS-terminating reverse proxy (Caddy, Nginx, Cloudflare Tunnel). Set `VELOCITY_PUBLIC_GAME_URL` and `VELOCITY_API_URL` to the public HTTPS URLs — the client turns `https://` into `wss://` automatically.

---

## Docker

```powershell
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"
docker build -t velocity-rush .
docker run --rm -p 8000:8000 -p 8501:8501 -v "${PWD}/data:/app/data" velocity-rush
```

- Open `http://localhost:8501/` (Streamlit + embedded game) and `http://localhost:8000/game/` (standalone).
- The volume mount keeps the SQLite database on the host so results survive container replacement. Omit it to start fresh every run.
- `SERVICE_MODE=all` (default) runs both services inside one container; `SERVICE_MODE=api` runs only FastAPI on `$PORT`; `SERVICE_MODE=ui` runs only Streamlit on `$PORT` and expects `VELOCITY_API_URL`.
- The image includes a `HEALTHCHECK` that probes `/api/health` (or `/_stcore/health` in `ui` mode).
- If you publish ports differently, set `VELOCITY_API_URL`: `docker run -e VELOCITY_API_URL=http://localhost:9000 -p 9000:8000 -p 8501:8501 velocity-rush`.

---

## Configuration reference

### Environment variables

| Variable | Used by | Default | Purpose |
| --- | --- | --- | --- |
| `VELOCITY_API_URL` (also `VELOCITY_API_BASE`, `API_URL`) | Streamlit app | derived from browser `Host` + `:8000`, else `http://127.0.0.1:8000` | Origin of the FastAPI server as seen by the dashboard script and the embedded game. |
| `VELOCITY_PUBLIC_GAME_URL` | API | request `X-Forwarded-Proto/Host` or `Host` | Public origin placed in invite links (`<origin>/?room=CODE`). Set to the Streamlit URL on Render. |
| `VELOCITY_LAN_INVITES` | API / mobile server | `1` | When enabled, loopback (`127.0.0.1`/`localhost`) invite links are rewritten to this machine's LAN IPv4 address (port preserved). Set to `0` to keep loopback links. |
| `VELOCITY_DB_PATH` | API | `data/velocity_rush.db` (dev) / `%LOCALAPPDATA%\VelocityRush\data\velocity_rush.db` (packaged `.exe`) | SQLite database file (directory created automatically). |
| `CORS_ORIGINS` | API | `*` | Comma-separated allowed origins for REST/WebSocket. |
| `WS_ALLOWED_ORIGINS` | API | `*` | Optional comma-separated allow-list for WebSocket `Origin` headers. |
| `VELOCITY_HOST` | `main.py` | `0.0.0.0` | Bind address (flag `--host` overrides). |
| `VELOCITY_API_PORT` / `VELOCITY_UI_PORT` | `main.py` | `8000` / `8501` | Service ports (flags `--api-port`, `--ui-port`). |
| `VELOCITY_NO_REEXEC` | `main.py` | unset | `1` disables automatic re-exec into `.venv`. |
| `VELOCITY_NO_WEBVIEW` | `main.py` | unset | `1` skips the pywebview/WebView2 window and uses the Edge/Chrome `--app` (or browser) fallback. |
| `PORT` | Docker / Render | — | Port for `SERVICE_MODE=api` or `ui` containers. |
| `SERVICE_MODE` | Docker | `all` | `all`, `api` or `ui`. |

Streamlit secrets (`.streamlit/secrets.toml`, gitignored) are also read when environment variables are absent:

```toml
VELOCITY_API_URL = "https://velocity-rush-api.onrender.com"
# or
[api]
url = "https://velocity-rush-api.onrender.com"
```

### In-browser overrides

- **Race server URL** — expand the sidebar's *Race server* section in the Streamlit dashboard to point the session at another API without restarting.
- **Query parameters** — `?api=https://api.example.com` overrides the API origin for the SPA; `?room=CODE` triggers auto-join (works on both `/?room=` and `/game/?room=`).
- **Profile & settings** — driver name, car, colour, track, laps, sound, volume, graphics and the **Mouse steering circle** toggle (`mouseDrive`, on by default) are saved in `localStorage`; sidebar widgets in Streamlit override the profile for the embedded session.

---

## Game systems

### Simulation (`game_engine/`)
- **Physics** — speed-dependent acceleration, drag, braking (and reverse up to 82 px/s), steering rate scaled by speed with reduced grip off-road, nitro thrust + tank drain/regeneration, wall clamping with scrape events, circle-based car-to-car separation with bump events.
- **Tracks** — polar control points interpolated with Catmull-Rom into a dense centre line; each track precomputes arc length, tangents, curvature, 12 checkpoint sectors and supports fast local projection with a fallback full scan.
- **AI** — each bot follows a racing line offset, looks ahead proportionally to speed, brakes for sharp curvature, manages its own nitro and recovers from walls; solo rosters give every bot a personality (skill, nitro bias, line phase).
- **Race** — fixed-timestep `step(dt)` returning `(slot, event)` pairs (`nitro`, `lap`, `finish`, `wall`, `bump`); checkpoint-ordered lap counting; finish classification with DNF support; time limit; compact snapshot payload and rich results payload.

### Authoritative networking (`multiplayer/manager.py`)
- Room status machine: `lobby → countdown (3.0 s) → racing → finished` (solo skips the lobby).
- 60 Hz fixed-step simulation per room, 30 Hz snapshots (`t:"s"`) with queued events (`t:"ev"`).
- Inputs are accepted only while `racing`, rate-limited (45 Hz), and reduced to `RaceInput(throttle, brake, left, right, nitro)` — any other field is ignored.
- Outbound messages per connection pass through a bounded queue (300 messages) that drops the oldest entry if a client stalls; inbound messages are capped at 4 KB and parsed defensively.
- Reconnection tokens (`welcome.token`) are stored in `sessionStorage`; a returning token reclaims the seat (kicking the older socket with close code 4001) and restores control of the car (`set_connected(True)`).
- Disconnected drivers are removed after their grace window (15 s lobby / 25 s race / 20 s results); host duties transfer to the next connected human; empty rooms are destroyed.

### Client rendering (`frontend/game/`)
- **3D renderer (`js/render3d/race-renderer3d.js`)** — Three.js r128 at `requestAnimationFrame` cadence: the high-detail 2D circuit artwork is used as the ground texture of a `PlaneGeometry` world, with procedural extruded neon barrier ribbons (sampled from the track centre line, with hairpin/overlap gaps so walls never cut across the asphalt), a start/finish gantry with checkered banner, hemisphere + key/fill directional lights, a player light, a 520-star ring, fog and a sky-coloured background.
- **Procedural 3D cars (`js/render3d/car-models.js`)** — each of the four body styles (`gt`, `muscle`, `hyper`, `ev`) is assembled from extruded side profiles, glass canopy, roof, racing stripes, splitter/diffuser/skirts, style-specific wings/hood scoops, head/tail lights, mirrors, exhausts, steerable spoked wheels, a soft shadow blob, underglow and additive nitro flame cones. Livery colours drive paint, rims, underglow and flames.
- **Chase camera** — interpolates between the last two snapshots 90 ms in the past (plus measured clock offset); follows the player with smoothed yaw, speed-dependent distance/height/FOV, corner roll, impact shake and nitro streaks; pulls back and widens in portrait for phones. World-space sparks, smoke and nitro particles, rival name tags, a bouncing chevron over your car and the nitro vignette are drawn on a 2D overlay canvas from projected 3D positions.
- **2D fallback (`js/race-renderer.js` → `RaceRenderer2D`)** — the original full Canvas renderer (pseudo-3D perspective track, shaded cars, particles, camera) stays in the bundle. `js/race-view.js` picks the 3D renderer only when WebGL is actually available and silently swaps in the 2D one if renderer creation fails, so the game runs everywhere.
- **3D hero (`js/render3d/hero3d.js` + `js/hero-stage.js`)** — the home screen turntable renders the selected car and livery on a glowing neon platform with rings, rotating tick marks and accent lights; falls back to the 2D vector hero without WebGL.
- **HUD** — speedometer arc with digital speed, gear-style nitro bar, lap counter, current/best/last lap, race clock, live position tower, minimap with sector dots, wrong-way warning, finish-window banner, countdown lights with key-cap hints.
- **Streamlit bridge (`streamlit.js`)** posts `streamlit:render` / `componentReady` / `setFrameHeight` messages and receives live profile/settings/invite updates from the sidebar.

---

## WebSocket protocol

Endpoint: `GET /ws` (optional `?token=<reconnect-token>`). All frames are JSON text.

### Client → server

| `type` | Fields | Notes |
| --- | --- | --- |
| `create_room` | `name`, `car_id`, `color` | Creates a lobby; caller becomes host. |
| `create_solo` | `name`, `car_id`, `color`, `track_id`, `laps` | Creates a solo room with 5 AI bots and starts the countdown. |
| `join_room` | `code`, `name`, `car_id`, `color` | Lobby or finished rooms only (finished → error `race_finished`). |
| `leave_room` | — | Acknowledged with `{"t":"left"}`; lobby seats are freed immediately. |
| `set_ready` | `ready` | Any driver in the lobby. |
| `update_player` | `name?`, `car_id?`, `color?` | Lobby/finished only. |
| `set_config` | `track_id?`, `laps?` | Host only, lobby only. |
| `start_race` | — | Host only; ≥2 connected humans, all ready. |
| `kick_player` | `player_id` | Host only, lobby only. |
| `race_again` | — | Host only, `finished` state; restarts countdown. |
| `return_to_lobby` | — | Host only, `finished` state, multiplayer only. |
| `input` | `up`, `down`, `left`, `right`, `nitro` (booleans) | Racing only, rate-limited. Extra keys ignored. |
| `request_state` | — | Resends room state (+ snapshot/results when relevant). |
| `ping` | `ts` | Answered with `pong` (`ct` = client ts, `st` = server ms). |

### Server → client

| `t` | Payload summary |
| --- | --- |
| `welcome` | `player_id`, `token`, `resumed`, `server_time`, `version` |
| `room_state` | `room{code, mode, host_id, status, track_id, laps, invite_link, countdown, race_id}`, `players[{player_id, slot, name, car_id, color, ready, connected, is_bot, is_host}]` |
| `race_started` | `server_time` |
| `s` (snapshot) | `ts`, `rt` (race time), `n` (racers), `f` (finished), `c`: one row per car `[slot, x, y, angle, speed, lap, nitro, position, flags, last_lap, best_lap]` |
| `ev` (events) | `e`: `[[slot, "lap"|"finish"|"nitro"|"wall"|"bump"], …]` |
| `finish_window` | `seconds`, `until_ms` — sent when the first human finishes in multiplayer |
| `results` | `results[…]`, `race_id`, `saved`, `room_code`, `track_id`, `laps`, `mode`, `reason`, `server_time` |
| `kicked` | `message` — you were removed by the host |
| `left` | Acknowledgement of `leave_room` |
| `pong` | `ct`, `st` |
| `error` | `code`, `message` — e.g. `room_not_found`, `room_full`, `name_taken`, `race_in_progress`, `host_only`, `need_players`, `not_ready`, `invalid_state`, `locked`, `rate_limited`, `invalid_json`, `invalid_message`, `unknown_type` |

Positions, speeds, lap counts and results exist only in server snapshots — there is no client message that can set them.

---

## SQLite, leaderboard & persistence

- File: `data/velocity_rush.db` in a dev checkout, or `%LOCALAPPDATA%\VelocityRush\data\velocity_rush.db` in the packaged `.exe` (override with `VELOCITY_DB_PATH`; resolved by `backend.config.database_path()`). Created automatically along with its parent directory.
- WAL journal mode; every call opens a short-lived connection, so the FastAPI threadpool, the room loop and the Streamlit process never share a connection.
- Tables:
  - `races` — `id`, `room_code`, `mode` (`solo`|`multi`), `track_id`, `laps`, `started_at`, `finished_at`, `winner_name`, `player_count`.
  - `results` — `race_id`, `player_id`, `player_key`, `player_name`, `car_id`, `color`, `is_bot`, `position`, `finished`, `total_time`, `best_lap`, `last_lap`, `laps_completed`, `points`.
- **Points** by finishing position: `10, 7, 5, 3, 2, 1` for P1–P6; 7th+, DNF and bots score 0.
- **Leaderboard aggregation** — grouped by `player_key` (the driver name case-folded and trimmed, so `Nova` and `nova` are the same driver), human players only, ranked by points → wins → best lap.
- **Filters** — optional `mode` (`solo`/`multi`) and `track` (`neon-harbor`/`sunset-canyon`/`midnight-circuit`).
- **Stats** — total races, drivers, solo/multiplayer split, fastest lap; history lists the newest races first.
- A race is saved **once**, in `_finish_race`, inside a single SQLite transaction; failures are logged and reported as `saved: false` without breaking the results screen.

REST endpoints: `GET /api/config`, `GET /api/leaderboard?mode=&track=&limit=`, `GET /api/history?limit=`, `GET /api/health` (`/health`), `GET /api/docs`.

---

## Testing

```powershell
cd "C:\Users\hp\OneDrive\Documents\MyNew Project\velocity rush (car racing game)"
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
pytest
```

56 tests, ~15 seconds, no network or browser required (`pytest.ini` limits discovery to `tests/`):

| File | Coverage |
| --- | --- |
| `tests/test_engine.py` | Car/colour catalogs and fallbacks; track geometry, projection, sectors and public payload on all 3 tracks; throttle/brake/steering; nitro boost + tank; off-road speed cap and wall clamping; 6-bot AI pack finishing a 1-lap race on every track; human input completing a lap; reversing over the line not counting; car-to-car collision separation + bump event; time-limit DNF handling; snapshot payload shape. |
| `tests/test_database.py` | Race + result persistence; case-insensitive driver grouping; bot exclusion and zero bot points; points table incl. 7th/DNF; mode/track filters and limits; stats; newest-first history; empty-result rejection; data survives reopening the file. |
| `tests/test_api.py` | `/api/health` and `/health`; `/api/config` catalogs and limits; `VELOCITY_PUBLIC_GAME_URL` vs forwarded headers; `/` → `/game/` redirect preserving query strings; static client/assets content types, cache headers and 404s; leaderboard/history endpoints and 422/404 validation. |
| `tests/test_launcher.py` | Default database path in dev vs frozen builds, `VELOCITY_DB_PATH` override precedence, `Database()` picking up the configured default, frozen Streamlit theme flags matching `.streamlit/config.toml`, `--api-only` + `--ui-only` rejection, `--desktop`/`--web` mode resolution (dev → web, frozen → desktop), `--desktop` + `--web` and `--desktop` + `--ui-only` rejection, worker flag parsing, `%LOCALAPPDATA%\VelocityRush` user-data folder, windowed-build log redirection, service-liveness and window watchdog helpers. |
| `tests/test_multiplayer.py` | Full WebSocket lifecycle against the real app and `RoomManager`: room creation, error codes (`need_players`, `room_not_found`, `name_taken`, `not_in_room`, `host_only`, `not_ready`, `race_in_progress`), config sync, readiness, countdown → racing, snapshot shape, inputs moving the car, spoofed fields ignored, disconnect + token resume mid-race, finish window, single persisted race, results payload, rematch, return-to-lobby, host migration; solo practice with bots and Race Again; lobby reconnect, kick and host transfer; 8-human capacity, sanitisation, malformed frames and ping/pong. |
| `tests/test_mobile_server.py` | The embedded APK server imported from `android/app/src/main/python/mobile_server.py` (the exact file Chaquopy packages): `/api/health`, `/api/config`, static `/game/*` with path-traversal protection and `/` → `/game/` redirect, a full WebSocket solo race with bots against the real `RoomManager` + SQLite, WebSocket origin allow-list, LAN invite-link generation / 0.0.0.0 binding, and the threaded `start()` facade with port fallback. |
| `tests/test_invite_links.py` | Multiplayer invite regression tests: loopback → LAN rewriting with port preservation, `VELOCITY_PUBLIC_GAME_URL`/`VELOCITY_LAN_INVITES` precedence, `room_state.invite_link`, the lobby anchor markup + pointer/underline CSS, paste-a-full-link handling, and the JS `extractRoomCode()` helper. |
| `tests/test_touch_layout.py` | CSS regression: `.touch-controls` and `.mouse-pad` must stack above the countdown overlay (so pedals can be held during 3-2-1) and the pedals must be hidden when the results screen is open. |

The WebSocket tests run in real time with shortened countdown/finish windows (`tests/conftest.py`) and complete decisive laps by placing the authoritative car just before the finish line, letting the real server physics and checkpoint code do the rest.

**Browser & packaged-app verification:** during development the full flows were exercised with Playwright driving system Chrome and the app's own pywebview/WebView2 desktop window (CDP attached, D3D11): the 3D renderer and 3D hero on all three tracks and in 390×844 portrait touch mode (~45–55 FPS headless with zero console errors), the forced 2D fallback with WebGL disabled, solo practice to the results screen and Race Again, a complete solo race driven **only with the mouse steering circle** (hold + drag steering, nitro push-up, brake pull-down, results screen), the Settings toggle and its persistence, two independent browser sessions creating/joining/inviting/racing/reloading/rematching, Streamlit sidebar profile edits propagating into the live embedded game and forwarding `?room=CODE`. The rebuilt windowed `VelocityRush.exe` was verified end-to-end as well: native window launch with the game, the mouse-only solo race inside the WebView2 window, Streamlit `--web` dashboard + embedded 3D game, a 2-player multiplayer race via invite link, DB persistence under `%LOCALAPPDATA%`, logs in `%LOCALAPPDATA%\VelocityRush\logs`, graceful window-close shutdown of the worker processes and the Edge/Chrome app-window fallback. The invite-link fix was additionally verified in the rebuilt WebView2 desktop window: the lobby renders the LAN link as a real anchor (`http://<lan-ip>:8015/?room=CODE`, underlined/pointer, `tagName=A`), clicking it as the host keeps the seat and shows the share hint, an external Chrome session opening that LAN URL redirects to `/game/?room=CODE` and auto-joins with 2 players, and the app exits cleanly through `pywebview.api.close_app()` (exit code 0).

**Android APK verification:** the signed release APK was installed on an Android 17 (API 37) x86_64 emulator and driven through its real WebView (DevTools attached to the app's WebView, `(wv)` WebView UA, 411×914 CSS viewport, ANGLE/WebGL 3D renderer active). A real OS touch on **PRACTICE VS AI** started a 1-lap Neon Harbor solo race; a real finger **pressed and held GAS during the 3-2-1 countdown** (`phase: countdown`, `touch.up: true`, pedal highlighted) and the car launched at GO (149 km/h within ~0.5 s); the race was driven to a classified finish (P6, `RACE COMPLETE`, 6 result rows) using only the on-screen touch buttons; the embedded server returned the saved race from `/api/leaderboard`, `/api/history` and `/api/health`; a real touch on **BACK TO HOME** returned to the home screen; the touch pedals were hidden on results; zero console errors. While testing this flow a real bug was found and fixed: the touch pedals sat below the countdown overlay (`z-index`), which made them unclickable for the first 3 seconds of every phone race — `.touch-controls` now stacks above the countdown overlay (locked in by `tests/test_touch_layout.py`). The invite-link fix was also verified on the rebuilt APK (Android 17 x86_64 emulator): the embedded server binds `0.0.0.0:47821` (confirmed in `/proc/net/tcp`), the lobby renders a clickable anchor with the emulator's LAN IP (e.g. `http://10.0.2.x:47821/?room=CODE`), that LAN address answers `/api/health` over the non-loopback interface, clicking the host's own link stays in the WebView with the single host seat and the share hint, a guest session auto-joining through the server gets the same LAN invite link, pasting the full link into **ROOM CODE** resolves to the 6-character code and joins with no error toast, and the host can leave the room cleanly. The browser/emulator harnesses are not part of the repository; the pytest suite above is the shipped regression net.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Activate.ps1 cannot be loaded because running scripts is disabled` | Run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that PowerShell window, or skip activation and use `.\.venv\Scripts\python.exe main.py`. |
| `python` is not recognized / wrong version | Install Python 3.12 and use `py -3.12 -m venv .venv`; the launcher always re-executes with `.venv`. |
| Port 8000 or 8501 already in use | Find and stop the owner: `Get-NetTCPConnection -LocalPort 8000 -State Listen \| Select-Object OwningProcess` then `Stop-Process -Id <pid> -Force`; or use `--api-port 8010 --ui-port 8511` (the dashboard then needs `VELOCITY_API_URL=http://127.0.0.1:8010`). |
| Dashboard loads but game shows *Cannot reach race server* | Make sure the API is running and `VELOCITY_API_URL` (dashboard) points at it; check `http://localhost:8000/api/health`. Use the sidebar **Race server** box to override per session. |
| Friends on Wi-Fi cannot connect | Allow ports 8000/8501 in Windows Firewall (Private profile), confirm all devices are on the same network (guest Wi-Fi isolation blocks peer traffic), and use the LAN URL printed by `python main.py`. |
| No sound | Browsers block audio until the first click/key press — press **Start** once; check volume in Settings and the sidebar sound toggle. |
| Race disconnected / page refreshed | The SPA reconnects automatically with the stored token and reclaims the seat (lobby 15 s, race 25 s, results 20 s grace). After that the room drops you and you can rejoin with the code (lobby) or wait for the next race. |
| `?room=CODE` says *No room found* | The room was closed, the code has a typo, the host's server restarted (rooms are in-memory), or you typed the code into a different server/app instance than the host's. Ask the host for a fresh invite and **open the invite link** (or paste the whole link into **ROOM CODE**); each packaged app runs its own embedded server, so the link is what routes your device to the host. |
| Render URL takes ~30–60 s to open | Free instance spun down after inactivity; the first request wakes it. Upgrade to an always-on plan to avoid it. |
| Leaderboard is empty after a redeploy | Free Render instances use ephemeral disks — see [Free-tier caveats](#free-tier-caveats-read-this) for persistence options. |
| **Packaged `.exe`** — *"Windows protected your PC"* | The build is unsigned: click **More info → Run anyway**, or build/sign your own copy. |
| **Packaged `.exe`** — nothing seems to happen / window flashes and closes / *Failed to load Python DLL* | Keep the entire folder (`VelocityRush.exe` + `_internal\`) together — copying only the `.exe` is not enough. Check `%LOCALAPPDATA%\VelocityRush\logs\velocity-rush.log` for the launcher and worker output; rebuild with `scripts\build_exe.ps1` if the folder is incomplete. |
| **Packaged `.exe`** — where are my times/scores? | In `%LOCALAPPDATA%\VelocityRush\data\velocity_rush.db`, not inside the app folder (which is treated as read-only). Delete that folder to reset the leaderboard. Set `VELOCITY_DB_PATH` to use another file. |
| **Packaged `.exe`** — dashboard shows *Cannot reach race server* | In `--web` mode the native window is also the launcher + both services: keep it open. If you ran with `--api-port`/`--ui-port`, close any other instance already using 8000/8501 and check the log file. |
| Desktop window does not open / *Native window unavailable* | The app needs the **Microsoft Edge WebView2 Runtime** (preinstalled on Windows 11; install the Evergreen Bootstrapper on older Windows 10 PCs). Until then the launcher opens an Edge/Chrome `--app` window, or your default browser if neither browser is installed. Set `VELOCITY_NO_WEBVIEW=1` to force that fallback; details are in `%LOCALAPPDATA%\VelocityRush\logs\velocity-rush.log`. |
| Mouse steering circle is missing | It only appears on desktop/laptop screens during a race (not on touch devices, the lobby, or the results screen). Enable **Settings → Driving → Mouse steering circle**; `Esc`/leaving the race and returning also refreshes it. Keyboard controls keep working regardless. |
| 3D view does not appear | The renderer needs WebGL. If WebGL is blocked or unavailable (old GPU, remote desktop, hardened browser) the game automatically uses the 2D renderer — everything still plays. Enable hardware acceleration / update GPU drivers to get 3D. |
| **Android APK** — *"App not installed"* / Play Protect warns about an unsafe app | The APK is signed with a debug key because it is distributed outside the Play Store: allow **Install unknown apps** for the app you are installing from and choose **More details → Install anyway**. It needs Android 7.0+ and an arm64-v8a or x86_64 device. |
| **Android APK** — stuck on `STARTING RACE SERVER...` or a blank screen | The first start can take a few seconds while the embedded Python runtime boots. If it persists, close the app from Recents (or **Back → Leave**) and relaunch; with USB debugging on, `adb logcat -s VelocityRush VelocityRushWeb` shows the native and WebView logs. |
| **Android APK** — friend can't join / *No room found* | Both devices must be on the same Wi-Fi, the host must keep the app open, and the guest should **tap the clickable LAN invite link** (it opens the host phone's game in the guest's browser and auto-joins) or paste the full link into **ROOM CODE**. Typing only the 6-character code into a *separate* APK/EXE instance talks to that device's own embedded server and cannot find the host's room — that's why the link carries the host's LAN address. Guest Wi-Fi / AP isolation and VPNs block peer traffic; use a hosted server for different networks (see [Deploying a public link](#deploying-a-public-link)). |
| **Android APK** — where are my leaderboard times? | In the app's private storage on the phone (`/data/user/0/com.vrishteacreates.velocityrush/files/velocity_rush.db`). Clearing the app's data or uninstalling resets the leaderboard. |

---

## Artwork, fonts & licensing

- **Artwork** — every car, track, backdrop, effect, app icon (`assets/velocity-rush.ico`, generated by `scripts/make_icon.py`; the Android launcher icons are generated from `assets/velocity-rush-256.png`), the logo (`assets/logo.svg`) and favicon (`assets/favicon.svg`) are original procedural vector/Canvas/3D/SVG/CSS work created for this project. No third-party sprite or image assets are bundled.
- **Audio** — all sound effects are synthesised at runtime with the Web Audio API; no audio files are shipped.
- **Fonts** — `Orbitron` and `Rajdhani` are loaded from Google Fonts in `frontend/game/index.html` under the **SIL Open Font License 1.1**; the UI falls back to system sans-serif when offline.
- **3D engine** — [Three.js](https://threejs.org/) r128, vendored locally as `frontend/game/vendor/three.min.js` (MIT License, © 2010–2021 three.js authors) so the 3D renderer and hero work offline with no CDN. The vendored file is unmodified.
- **Code** — written for this project; third-party runtime dependencies (FastAPI, uvicorn, websockets, Streamlit, pywebview, pythonnet, clr-loader, Bottle, proxy_tools, cffi) are used under their respective open-source licences (MIT / BSD / Apache 2.0). The packaged `.exe` bundles those dependencies plus Three.js and the Microsoft WebView2 SDK interop DLLs under their original licences (WebView2 SDK: BSD-style Microsoft licence; the WebView2 Runtime itself is a separate Microsoft component installed on the machine, not redistributed here). The Android APK bundles Chaquopy (MIT) with the CPython runtime (PSF licence), AndroidX (Apache 2.0) and the same Three.js file; everything else in the APK is this project's own code or the Android framework.

---

## Known limits & ideas

- Rooms, reconnect tokens and the room loop live in one API process; horizontal scaling needs a shared store/pub-sub.
- No spectators or text chat yet; the grid is capped at 8 racers.
- AI bots use the same physics as humans but do not currently make pit-style mistakes or block defensively.
- The 3D circuit ground is the pre-rendered circuit artwork mapped onto a plane (not a hand-modelled mesh track); barriers, gantry, cars, stars and effects are real 3D geometry.
- The Windows `.exe` is an unsigned PyInstaller one-folder windowed build with a native WebView2 window (about 220 MB unpacked); there is no auto-updater, MSI installer or bundled WebView2 runtime (the Edge/Chrome app window and default browser are fallbacks when WebView2 is absent). On non-Windows systems `--desktop` uses pywebview's own GTK/Qt backend if installed, otherwise an app window or the default browser.
- The Android APK (about 38 MB) is a debug-key-signed release build distributed outside the Play Store, with arm64-v8a + x86_64 runtimes only. Its embedded server listens on all interfaces so friends on the same Wi-Fi can join through the LAN invite link; it is not reachable from other networks (use a hosted server for that), and the host phone must stay awake with the app open. Solo practice, leaderboard and history remain fully offline. It is locked to portrait and not listed on Google Play.
- Possible extensions: ghost replays from recorded snapshots, tournament brackets, daily track rotation, Redis/Postgres persistence for hosted deployments, a signed one-file installer.
