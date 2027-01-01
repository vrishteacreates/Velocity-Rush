"""SQLite storage tests: persistence, leaderboard aggregation, filters and stats."""

from __future__ import annotations


def _result(
    position: int,
    name: str,
    *,
    finished: bool = True,
    is_bot: bool = False,
    total_time: float | None = 25.0,
    best_lap: float | None = 12.0,
    pid: str | None = None,
    car_id: str = "vortex-gt",
) -> dict:
    return {
        "player_id": pid or f"pid-{name}-{position}",
        "slot": position - 1,
        "name": name,
        "car_id": car_id,
        "color": "cryo",
        "is_bot": is_bot,
        "position": position,
        "finished": finished,
        "total_time": total_time if finished else None,
        "best_lap": best_lap if finished else None,
        "last_lap": best_lap if finished else None,
        "laps_completed": 1 if finished else 0,
    }


def _save(db, results, *, code="ABC123", mode="multi", track="neon-harbor", laps=1):
    return db.save_race(
        room_code=code,
        mode=mode,
        track_id=track,
        laps=laps,
        started_at=None,
        results=results,
    )


def test_save_race_and_leaderboard_grouping(db):
    race_id = _save(
        db,
        [
            _result(1, "Nova", total_time=25.0, best_lap=12.0),
            _result(2, "Blaze", total_time=26.5, best_lap=12.4),
            _result(3, "Ghost AI", is_bot=True, pid="bot-1", total_time=27.0, best_lap=12.8),
            _result(4, "nova", finished=False, total_time=None, best_lap=None),
        ],
    )
    assert race_id >= 1

    board = db.leaderboard()
    # Bots are excluded; "Nova" and "nova" are the same driver (case-insensitive).
    assert [entry["player_name"] for entry in board] == ["nova", "Blaze"]
    nova, blaze = board
    assert nova["rank"] == 1 and blaze["rank"] == 2
    assert nova["points"] == 10 and nova["races"] == 2 and nova["wins"] == 1
    assert nova["best_lap"] == 12.0
    assert nova["avg_position"] == 1.0  # DNFs do not contribute to average position
    assert blaze["points"] == 7 and blaze["wins"] == 0 and blaze["races"] == 1

    history = db.history()
    assert len(history) == 1
    assert history[0]["room_code"] == "ABC123" and history[0]["mode"] == "multi"
    assert history[0]["winner_name"] == "Nova" and history[0]["player_count"] == 4
    assert history[0]["human_players"] == 3  # the bot is excluded from the human count


def test_points_follow_position_and_skip_bots(db):
    results = [
        _result(1, "P1", pid="h1"),
        _result(2, "Bot A", is_bot=True, pid="bot-a"),
        _result(3, "P2", pid="h2"),
        _result(4, "P3", pid="h3"),
        _result(5, "P4", pid="h4"),
        _result(6, "P5", pid="h5"),
        _result(7, "P6", pid="h6"),
        _result(8, "DNF", finished=False, pid="h7"),
    ]
    _save(db, results)
    with db._connect() as conn:
        rows = {
            row["player_id"]: (row["points"], row["is_bot"], row["player_key"])
            for row in conn.execute("SELECT player_id, points, is_bot, player_key FROM results")
        }
    # Human points are the finishing position's award; bots always score 0.
    assert rows["h1"] == (10, 0, "p1")
    assert rows["bot-a"] == (0, 1, "bot:bot-a")
    assert rows["h2"] == (5, 0, "p2")
    assert rows["h3"] == (3, 0, "p3")
    assert rows["h4"] == (2, 0, "p4")
    assert rows["h5"] == (1, 0, "p5")
    assert rows["h6"][0] == 0  # 7th place scores nothing in a big grid
    assert rows["h7"][0] == 0  # DNF scores nothing

    board = {entry["player_name"]: entry for entry in db.leaderboard(limit=100)}
    assert "Bot A" not in board
    assert board["P1"]["points"] == 10 and board["P2"]["points"] == 5


def test_filters_limit_and_mode_track_breakdown(db):
    _save(db, [_result(1, "SoloAce", total_time=20.0)], code="S11111", mode="solo", track="neon-harbor")
    _save(
        db,
        [_result(1, "SoloAce", total_time=30.0), _result(2, "Rival", total_time=31.0)],
        code="S22222",
        mode="solo",
        track="sunset-canyon",
    )
    _save(
        db,
        [_result(1, "Rival", total_time=24.0), _result(2, "SoloAce", total_time=25.0)],
        code="M33333",
        mode="multi",
        track="midnight-circuit",
    )

    assert [e["player_name"] for e in db.leaderboard(mode="solo")] == ["SoloAce", "Rival"]
    assert [e["player_name"] for e in db.leaderboard(mode="multi")] == ["Rival", "SoloAce"]
    assert [e["player_name"] for e in db.leaderboard(track_id="sunset-canyon")] == ["SoloAce", "Rival"]
    assert [e["player_name"] for e in db.leaderboard(mode="multi", track_id="neon-harbor")] == []
    assert len(db.leaderboard(limit=1)) == 1

    solo_ace = next(e for e in db.leaderboard() if e["player_name"] == "SoloAce")
    assert solo_ace["points"] == 27 and solo_ace["races"] == 3 and solo_ace["wins"] == 2
    assert solo_ace["best_lap"] == 12.0
    assert solo_ace["avg_position"] == 1.33  # (1 + 1 + 2) / 3 rounded to 2 decimals

    stats = db.stats()
    assert stats["total_races"] == 3
    assert stats["total_drivers"] == 2
    assert stats["solo_races"] == 2 and stats["multiplayer_races"] == 1
    assert stats["fastest_lap"] == 12.0
    assert db.total_races() == 3

    history = db.history(limit=2)
    assert len(history) == 2
    assert history[0]["room_code"] == "M33333"  # newest first
    assert history[1]["room_code"] == "S22222"


def test_save_race_rejects_empty_results_and_persists_across_instances(db, tmp_path):
    import pytest

    with pytest.raises(ValueError):
        _save(db, [])

    _save(db, [_result(1, "Persistent", total_time=22.0)], mode="solo")
    from database.db import Database

    reopened = Database(db.path)
    board = reopened.leaderboard()
    assert len(board) == 1 and board[0]["player_name"] == "Persistent"
    assert reopened.total_races() == 1
