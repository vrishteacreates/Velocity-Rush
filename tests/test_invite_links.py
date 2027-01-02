"""Invitation link regression tests.

The invite shared from the lobby must be a real, clickable URL that opens the
game and joins the room on any device on the same network. Historically the
desktop app / APK (which load the game from 127.0.0.1) handed out
``http://127.0.0.1:PORT/?room=CODE`` links: clicking those on another device
opened *its own* localhost and typing the code there reported "room not found".
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from backend import config as cfg

ROOT = Path(__file__).resolve().parent.parent


def test_public_game_url_loopback_is_replaced_with_lan_address(monkeypatch):
    monkeypatch.delenv("VELOCITY_PUBLIC_GAME_URL", raising=False)
    monkeypatch.delenv("VELOCITY_LAN_INVITES", raising=False)
    monkeypatch.setattr(cfg, "lan_ipv4", lambda: "192.168.1.42")

    # Loopback hosts used by the desktop app and the Android WebView become the
    # machine's Wi-Fi address, keeping the port so the link stays reachable.
    assert cfg.public_game_url({"host": "127.0.0.1:8000"}, "http", prefer_lan=True) == "http://192.168.1.42:8000"
    assert cfg.public_game_url({"host": "localhost:47821"}, "http", prefer_lan=True) == "http://192.168.1.42:47821"
    assert cfg.public_game_url({"host": "[::1]:8501"}, "http", prefer_lan=True) == "http://192.168.1.42:8501"

    # Real LAN / public hosts are already reachable and stay untouched.
    assert cfg.public_game_url({"host": "192.168.1.7:8000"}, "http", prefer_lan=True) == "http://192.168.1.7:8000"
    proxied = {"x-forwarded-proto": "https", "x-forwarded-host": "race.example.com"}
    assert cfg.public_game_url(proxied, "http", prefer_lan=True) == "https://race.example.com"

    # Without prefer_lan (e.g. /api/config) the reported origin is unchanged.
    assert cfg.public_game_url({"host": "127.0.0.1:8000"}, "http") == "http://127.0.0.1:8000"

    # Opt-out switch and offline machines keep the original loopback URL.
    monkeypatch.setenv("VELOCITY_LAN_INVITES", "0")
    assert cfg.public_game_url({"host": "127.0.0.1:8000"}, "http", prefer_lan=True) == "http://127.0.0.1:8000"
    monkeypatch.delenv("VELOCITY_LAN_INVITES")
    monkeypatch.setattr(cfg, "lan_ipv4", lambda: None)
    assert cfg.public_game_url({"host": "localhost:8000"}, "http", prefer_lan=True) == "http://localhost:8000"

    # An explicit public URL always wins.
    monkeypatch.setattr(cfg, "lan_ipv4", lambda: "192.168.1.42")
    monkeypatch.setenv("VELOCITY_PUBLIC_GAME_URL", "play.example.com")
    assert cfg.public_game_url({"host": "127.0.0.1:8000"}, "http", prefer_lan=True) == "https://play.example.com"


def test_room_state_invite_link_uses_lan_address(client, monkeypatch):
    monkeypatch.delenv("VELOCITY_PUBLIC_GAME_URL", raising=False)
    monkeypatch.delenv("VELOCITY_LAN_INVITES", raising=False)
    monkeypatch.setattr(cfg, "lan_ipv4", lambda: "192.168.1.42")

    with client.websocket_connect("/ws", headers={"host": "127.0.0.1:8000"}) as host:
        welcome = host.receive_json()
        assert welcome["t"] == "welcome"
        host.send_json({"type": "create_room", "name": "LanHost", "car_id": "vortex-gt", "color": "cryo"})
        room_msg = None
        for _ in range(50):
            msg = host.receive_json()
            if msg.get("t") == "room_state":
                room_msg = msg
                break
        assert room_msg is not None
        code = room_msg["room"]["code"]
        link = room_msg["room"]["invite_link"]
        assert link == f"http://192.168.1.42:8000/?room={code}"
        assert link.startswith("http://") and f"room={code}" in link


def test_lobby_renders_invite_as_clickable_link():
    html = (ROOT / "frontend" / "game" / "index.html").read_text(encoding="utf-8")
    # The invite is an anchor with a real href, not a plain readonly text box.
    anchor = re.search(r"<a\b[^>]*\bid=\"invite-link\"[^>]*>", html)
    assert anchor, "lobby must render <a id=\"invite-link\">"
    assert "<input" not in anchor.group(0)
    assert re.search(r"<input[^>]*\bid=\"invite-link-input\"[^>]*type=\"hidden\"", html)

    # Pasting a full invite link into the room-code field must not be truncated
    # to 6 characters by the HTML maxlength before JS can extract ?room=CODE.
    join_input = re.search(r"<input\b[^>]*\bid=\"join-code-input\"[^>]*>", html).group(0)
    maxlength = int(re.search(r"maxlength=\"(\d+)\"", join_input).group(1))
    assert maxlength >= 64

    css = (ROOT / "frontend" / "game" / "styles.css").read_text(encoding="utf-8")
    rule = re.search(r"(?m)^\.invite-link\s*\{([^}]*)\}", css)
    assert rule and "cursor: pointer" in rule.group(1) and "underline" in rule.group(1)

    ui = (ROOT / "frontend" / "game" / "js" / "ui.js").read_text(encoding="utf-8")
    assert "this.el.inviteLink.setAttribute(\"href\", link)" in ui
    assert "this.el.inviteLink.textContent = link" in ui
    # Clicking the link while already seated must not reload onto the LAN origin
    # and leave a duplicate/disconnected ghost player in the room.
    assert "already in this room" in ui and "e.preventDefault()" in ui

    config_js = (ROOT / "frontend" / "game" / "js" / "config.js").read_text(encoding="utf-8")
    assert "export function extractRoomCode" in config_js
    assert "room=([A-Za-z0-9]{1,12})" in config_js


def test_extract_room_code_accepts_codes_and_links():
    """Mirror the JS helper: full links yield ?room=CODE, garbage URLs yield ''."""
    import subprocess
    import shutil

    node = shutil.which("node")
    if not node:  # pragma: no cover - node is optional on dev machines
        return
    script = (
        "import { extractRoomCode, normalizeRoomCode } from './frontend/game/js/config.js';"
        "const out = {"
        "link: extractRoomCode('http://192.168.1.42:8000/?room=K7M2QX'),"
        "gameLink: extractRoomCode('https://host/game/?room=k7m2qx&utm=x'),"
        "code: extractRoomCode('k7m2qx'),"
        "spaced: normalizeRoomCode(' k7m-2q x '),"
        "noRoom: extractRoomCode('http://192.168.1.42:8000/game/')"
        "}; console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(
        [node, "--input-type=module", "--eval", script],
        cwd=str(ROOT), capture_output=True, text=True, timeout=20,
    )
    assert proc.returncode == 0, proc.stderr
    data = json.loads(proc.stdout.strip().splitlines()[-1])
    assert data == {
        "link": "K7M2QX",
        "gameLink": "K7M2QX",
        "code": "K7M2QX",
        "spaced": "K7M2QX",
        "noRoom": "",
    }
