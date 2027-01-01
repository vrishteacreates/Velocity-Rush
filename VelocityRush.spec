# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the standalone Velocity Rush Windows app.

Build from the project root (use the project virtualenv)::

    .\\.venv\\Scripts\\python.exe -m PyInstaller --noconfirm --clean VelocityRush.spec

Output: ``dist/VelocityRush/VelocityRush.exe`` plus its ``_internal`` folder.
The one-folder layout is deliberate: the launcher spawns child processes
(game server + optional Streamlit UI) from the same executable, so a one-file
build would unpack the whole bundle three times on every launch.

The exe is a windowed (``console=False``) desktop app: it opens the game in a
native WebView2 window through pywebview (Edge/Chrome app window and the
default browser are fallbacks). ``VelocityRush.exe --web`` additionally shows
the Streamlit command center in the same native window, ``--no-browser`` runs
the services only, and runtime logs go to
``%LOCALAPPDATA%\\VelocityRush\\logs\\velocity-rush.log``.
"""

from pathlib import Path

from PyInstaller.utils.hooks import collect_all, collect_submodules, copy_metadata

ROOT = Path(SPECPATH)

# ---- bundled data files (resolved inside the exe via sys._MEIPASS) ---------
datas = [
    (str(ROOT / "frontend" / "game"), "frontend/game"),
    (str(ROOT / "assets"), "assets"),
    (str(ROOT / "streamlit_app.py"), "."),
    (str(ROOT / ".streamlit" / "config.toml"), ".streamlit"),
]
binaries = []

# ---- hidden imports ---------------------------------------------------------
hiddenimports = [
    # our own modules imported lazily inside the worker entry points
    "backend.main",
    "frontend.component",
    # uvicorn is pinned to asyncio + h11 + websockets in the frozen worker
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.websockets_sansio_impl",
    "uvicorn.lifespan.on",
]

# Streamlit ships static assets + loads many modules dynamically.
for package in ("streamlit",):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(package)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

hiddenimports += collect_submodules("uvicorn")
hiddenimports += collect_submodules("websockets")

# ---- native desktop window (pywebview -> pythonnet -> WebView2) -------------
# pywebview imports its GUI backend dynamically, so pull in every Windows
# platform module (and skip the Linux/macOS-only toolkits). The webview
# PyInstaller hook (entry point) bundles webview/lib (WebView2 interop DLLs +
# WebView2Loader runtimes); hook-clr collects Python.Runtime.dll and
# hook-clr_loader collects the .NET Framework loader DLLs.
_skip_webview = (
    "webview.platforms.gtk",
    "webview.platforms.qt",
    "webview.platforms.cocoa",
    "webview.platforms.cef",
    "webview.platforms.android",
)
hiddenimports += collect_submodules("webview", filter=lambda name: not name.startswith(_skip_webview))
hiddenimports += collect_submodules("clr_loader")
hiddenimports += [
    "clr",
    "pythonnet",
    "proxy_tools",
    "bottle",
    "cffi",
    "_cffi_backend",
    "webview.platforms.winforms",
    "webview.platforms.edgechromium",
]

# importlib.metadata lookups performed by Streamlit and friends at runtime.
for dist in (
    "streamlit",
    "altair",
    "narwhals",
    "pandas",
    "numpy",
    "pyarrow",
    "packaging",
    "pillow",
    "protobuf",
    "click",
    "itsdangerous",
    "jinja2",
    "jsonschema",
    "requests",
    "python-dateutil",
    "tzdata",
    "pydantic",
    "tenacity",
    "toml",
    "cachetools",
    "gitpython",
    # desktop window stack
    "pywebview",
    "pythonnet",
    "clr_loader",
    "proxy_tools",
    "bottle",
    "cffi",
    "pycparser",
):
    try:
        datas += copy_metadata(dist)
    except Exception as exc:  # optional distribution not installed
        print(f"[spec] metadata skipped for {dist}: {exc}")

excludes = [
    "tkinter",
    "pytest",
    "playwright",
    "matplotlib",
    "scipy",
    "IPython",
    "notebook",
    "jupyter",
    "pip",
]

a = Analysis(
    ["main.py"],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="VelocityRush",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,  # windowed desktop app: no console window (logs go to %LOCALAPPDATA%\VelocityRush\logs)
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ROOT / "assets" / "velocity-rush.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="VelocityRush",
)
