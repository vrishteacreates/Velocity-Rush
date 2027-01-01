"""HTTP API tests: health, config, leaderboard, history, static client, headers."""

from __future__ import annotations


def _seed_race(db, *, mode="solo", track="neon-harbor", results=None):
    results = results or [
        {
            "player_id": "p1",
            "slot": 0,
            "name": "SeedDriver",
            "car_id": "vortex-gt",
            "color": "cryo",
            "is_bot": False,
            "position": 1,
            "finished": True,
            "total_time": 21.5,
            "best_lap": 10.2,
            "laps_completed": 1,
        }
    ]
    return db.save_race(room_code="SEED01", mode=mode, track_id=track, laps=1, started_at=None, results=results)


def test_health_endpoints(client):
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["app"] == "Velocity Rush"
    assert body["version"]
    assert body["server_time"] > 0
    assert set(body["multiplayer"]) >= {"rooms", "online_players", "active_races"}
    assert body["total_races"] == 0

    # Alias used by Render/Docker health checks.
    alias = client.get("/health")
    assert alias.status_code == 200 and alias.json()["status"] == "ok"


def test_config_exposes_catalogs_and_limits(client):
    cfg = client.get("/api/config").json()
    assert len(cfg["cars"]) == 6
    assert len(cfg["colors"]) >= 6
    assert len(cfg["tracks"]) == 3
    assert cfg["defaults"]["car_id"] == "vortex-gt"
    assert cfg["defaults"]["track_id"] == "neon-harbor"
    limits = cfg["limits"]
    assert limits["max_humans"] == 8 and limits["max_players"] == 8
    assert limits["solo_bots"] == 5
    assert limits["min_laps"] == 1 and limits["max_laps"] >= 3
    assert limits["countdown_seconds"] == 3.0
    assert limits["snapshot_hz"] == 30
    assert cfg["public_game_url"].startswith("http://")
    track = cfg["tracks"][0]
    assert {"id", "name", "points", "length_km", "theme"} <= set(track)


def test_public_game_url_prefers_env_then_forwarded_headers(client, monkeypatch):
    monkeypatch.delenv("VELOCITY_PUBLIC_GAME_URL", raising=False)
    proxied = client.get(
        "/api/config",
        headers={"x-forwarded-proto": "https", "x-forwarded-host": "race.example.com"},
    ).json()
    assert proxied["public_game_url"] == "https://race.example.com"

    monkeypatch.setenv("VELOCITY_PUBLIC_GAME_URL", "play.example.com")
    forced = client.get(
        "/api/config",
        headers={"x-forwarded-proto": "https", "x-forwarded-host": "race.example.com"},
    ).json()
    assert forced["public_game_url"] == "https://play.example.com"


def test_root_redirects_to_canonical_game_url_preserving_invite(client):
    plain = client.get("/", follow_redirects=False)
    assert plain.status_code == 307
    assert plain.headers["location"] == "/game/"

    invite = client.get("/?room=ABC123&utm=share", follow_redirects=False)
    assert invite.status_code == 307
    assert invite.headers["location"] == "/game/?room=ABC123&utm=share"


def test_static_game_client_and_assets_are_served(client):
    index = client.get("/game/")
    assert index.status_code == 200
    assert "text/html" in index.headers["content-type"]
    assert "Velocity Rush" in index.text
    assert index.headers.get("cache-control") == "no-cache"
    assert index.headers.get("x-content-type-options") == "nosniff"

    for path, content_type in (
        ("/game/styles.css", "text/css"),
        ("/game/js/main.js", "javascript"),
        ("/game/js/render/tracks.js", "javascript"),
        ("/game/favicon.svg", "svg"),
        ("/assets/logo.svg", "svg"),
    ):
        resp = client.get(path)
        assert resp.status_code == 200, path
        assert content_type in resp.headers["content-type"], path

    missing = client.get("/game/js/definitely-missing.js")
    assert missing.status_code == 404


def test_leaderboard_and_history_endpoints(client, game_db):
    _seed_race(game_db, mode="solo", track="neon-harbor")
    _seed_race(
        game_db,
        mode="multi",
        track="sunset-canyon",
        results=[
            {
                "player_id": "p2", "slot": 0, "name": "SpeedKing", "car_id": "blaze-r", "color": "inferno",
                "is_bot": False, "position": 1, "finished": True, "total_time": 24.0, "best_lap": 11.5, "laps_completed": 1,
            },
            {
                "player_id": "p1", "slot": 1, "name": "SeedDriver", "car_id": "vortex-gt", "color": "cryo",
                "is_bot": False, "position": 2, "finished": True, "total_time": 25.0, "best_lap": 11.9, "laps_completed": 1,
            },
        ],
    )

    all_entries = client.get("/api/leaderboard").json()
    assert [e["player_name"] for e in all_entries["entries"]] == ["SeedDriver", "SpeedKing"]
    assert all_entries["stats"]["total_races"] == 2
    assert all_entries["filters"] == {"mode": None, "track": None}

    solo = client.get("/api/leaderboard", params={"mode": "solo"}).json()
    assert [e["player_name"] for e in solo["entries"]] == ["SeedDriver"]
    assert solo["entries"][0]["points"] == 10

    multi = client.get("/api/leaderboard", params={"mode": "multi", "track": "sunset-canyon"}).json()
    assert [e["player_name"] for e in multi["entries"]] == ["SpeedKing", "SeedDriver"]
    assert multi["entries"][0]["points"] == 10 and multi["entries"][1]["points"] == 7

    assert client.get("/api/leaderboard", params={"limit": 1}).json()["entries"].__len__() == 1
    assert client.get("/api/leaderboard", params={"limit": 0}).status_code == 422
    assert client.get("/api/leaderboard", params={"limit": 101}).status_code == 422
    assert client.get("/api/leaderboard", params={"mode": "bogus"}).status_code == 422
    assert client.get("/api/leaderboard", params={"track": "nope"}).status_code == 404

    hist = client.get("/api/history", params={"limit": 5}).json()
    assert len(hist["entries"]) == 2
    assert hist["entries"][0]["track_id"] == "sunset-canyon"  # newest first
    assert client.get("/api/history", params={"limit": 0}).status_code == 422
