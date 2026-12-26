import datetime as dt
import os
import sqlite3
import subprocess
import sys

import pytest

from conftest import ROOT, T0, populate


def test_schema_rejects_invalid_values(con):
    con.execute("INSERT INTO zones VALUES ('Z', 6, 'red')")
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO zones VALUES ('W', 6, 'violeta')")
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO nodes (zone, label, resource, tier) VALUES ('Z', 'a', 'oro', 6)")
    nid = con.execute("INSERT INTO nodes (zone, label, resource, tier) VALUES ('Z', 'a', 'wood', 6)").lastrowid
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO observations (node_id, ts, state) VALUES (?, 'x', 'roto')", (nid,))
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO observations (node_id, ts, state, enchantment) "
                    "VALUES (?, 'x', 'harvested', 5)", (nid,))
    with pytest.raises(sqlite3.IntegrityError):  # duplicate node in the same zone
        con.execute("INSERT INTO nodes (zone, label, resource, tier) VALUES ('Z', 'a', 'fiber', 6)")


def test_where_the_database_lives():
    import db
    assert db.resolve_db_path("sim.db") == ROOT / "private" / "data" / "sim.db"   # bare name
    assert str(db.resolve_db_path("./sim.db")) == "sim.db"                         # path: respected
    assert str(db.resolve_db_path("/tmp/sim.db")) == "/tmp/sim.db"


def test_foreign_keys_enabled(con):
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO observations (node_id, ts, state) VALUES (999, 'x', 'empty')")


def run_cli(tmp_path, *args):
    env = dict(os.environ, ALBION_DB=str(tmp_path / "cli.db"))
    return subprocess.run([sys.executable, str(ROOT / "src" / "record.py"), *args],
                          capture_output=True, text=True, env=env, cwd=ROOT)


def test_cli_full_flow(tmp_path):
    assert run_cli(tmp_path, "zone", "Z1", "6", "red").returncode == 0
    r = run_cli(tmp_path, "connection", "Z1", "Z2", "4")
    assert r.returncode == 0 and "created without tier" in r.stdout
    # new node without a resource -> clear error
    r = run_cli(tmp_path, "obs", "Z1", "lake", "harvested")
    assert r.returncode != 0 and "--resource" in r.stderr
    assert run_cli(tmp_path, "obs", "Z1", "lake", "harvested", "--resource", "wood",
                  "--tier", "6", "--enc", "2", "--ago", "30").returncode == 0
    assert run_cli(tmp_path, "obs", "Z1", "lake", "empty").returncode == 0
    assert run_cli(tmp_path, "hunt", "Z2", "mammoth", "6", "killed", "--hides", "40",
                  "--minutes", "6", "--gear", "bow").returncode == 0

    con = sqlite3.connect(tmp_path / "cli.db")
    obs = con.execute("SELECT state, enchantment, ts FROM observations ORDER BY id").fetchall()
    assert [o[0] for o in obs] == ["harvested", "empty"]
    assert obs[0][1] == 2 and obs[1][1] is None      # 'empty' does not store enchantment
    assert obs[0][2] < obs[1][2]                     # --ago moves the time back
    assert con.execute("SELECT COUNT(*) FROM connections").fetchone()[0] == 2  # two-way
    assert con.execute("SELECT hides FROM hunts").fetchone()[0] == 40

    assert "Deleted" in run_cli(tmp_path, "undo").stdout
    assert con.execute("SELECT COUNT(*) FROM observations").fetchone()[0] == 1


def test_sessions_and_experiment(tmp_path):
    import experiment
    from db import connect
    assert run_cli(tmp_path, "session", "end").returncode != 0               # nothing open
    assert run_cli(tmp_path, "session", "start", "route", "--ago", "60").returncode == 0
    assert run_cli(tmp_path, "session", "start", "free").returncode != 0     # one is already open
    assert run_cli(tmp_path, "obs", "Z1", "a", "harvested", "--resource", "fiber", "--tier", "6",
                  "--enc", "3", "--ago", "30").returncode == 0
    assert run_cli(tmp_path, "session", "end", "--silver", "100000").returncode == 0
    con = connect(tmp_path / "cli.db")
    (s,) = experiment.sessions_with_metrics(con)
    assert s["strategy"] == "route"
    assert abs(s["points_per_h"] - 4.0) < 0.2        # one .3 (weight 4) in an hour
    assert abs(s["silver_per_h"] - 100000) < 2000
    assert experiment.draw(con) == "free"            # completes the block


def test_simultaneous_sessions_do_not_mix_players(con):
    import analysis
    import experiment
    obs = [(f"m{i}", 5 + i, "harvested", 0) for i in range(10)]
    populate(con, [("Z", 8, "red")], nodes=[("Z", label, "mammoth", 8) for label, *_ in obs], obs=obs)
    con.execute("UPDATE observations SET player = CASE WHEN id <= 9 THEN 'a' ELSE 'b' END")
    end = T0 + dt.timedelta(minutes=60)
    con.executemany("INSERT INTO sessions (started_at, ended_at, strategy, player) VALUES (?, ?, ?, ?)",
                    [(T0.isoformat(), end.isoformat(), "hunt_route", "a"),
                     (T0.isoformat(), end.isoformat(), "hunt_free", "b")])
    by_arm = {s["strategy"]: s["points_per_h"] for s in experiment.sessions_with_metrics(con)}
    assert by_arm == {"hunt_route": 9, "hunt_free": 1}
    assert analysis.summarize_mammoths(con)["kills_per_h"] == 5   # 10 mammoths in 2 player-hours


def test_bootstrap_detects_a_clear_difference():
    import experiment
    diff, lo, hi = experiment.bootstrap_difference([10, 11, 12, 13] * 5, [5, 6, 7, 8] * 5)
    assert lo > 0 and abs(diff - 5) < 1e-9


def test_kinds_of_mammoth(tmp_path):
    from db import MAMMOTH_KINDS, connect
    from model import MAMMOTHS
    import analysis
    assert tuple(MAMMOTHS) == MAMMOTH_KINDS
    assert run_cli(tmp_path, "mammoth", "Steppe", "old", "killed", "--kind", "guardian", "--calf").returncode == 0
    assert run_cli(tmp_path, "mammoth", "Steppe", "lake-1", "killed").returncode == 0
    con = connect(tmp_path / "cli.db")
    assert [tuple(r) for r in con.execute("SELECT tier, kind FROM nodes ORDER BY id")] == [(6, "guardian"), (8, "common")]
    r = analysis.summarize_mammoths(con)
    assert r["by_kind"] == {"guardian": (1, 1), "common": (1, 0)} and r["rate"][0] == 0


def test_older_database_gets_the_kind_column(tmp_path):
    from db import connect
    con = connect(tmp_path / "old.db")
    con.execute("ALTER TABLE nodes DROP COLUMN kind") if sqlite3.sqlite_version_info >= (3, 35) else pytest.skip()
    con.commit(); con.close()
    assert "kind" in {r["name"] for r in connect(tmp_path / "old.db").execute("PRAGMA table_info(nodes)")}


def test_cli_mammoth(tmp_path):
    from db import connect
    assert run_cli(tmp_path, "mammoth", "Steppe", "lake-1", "killed", "--minutes", "4").returncode == 0
    assert run_cli(tmp_path, "mammoth", "Steppe", "lake-1", "killed", "--calf").returncode == 0
    assert run_cli(tmp_path, "mammoth", "Steppe", "lake-1", "absent", "--calf").returncode != 0
    assert run_cli(tmp_path, "mammoth", "Steppe", "lake-1", "absent").returncode == 0
    assert run_cli(tmp_path, "obs", "Steppe", "lake-1", "empty").returncode == 0  # same spot
    assert run_cli(tmp_path, "obs", "Steppe", "tree", "harvested", "--resource", "wood",
                  "--tier", "8").returncode == 0
    assert run_cli(tmp_path, "mammoth", "Steppe", "tree", "killed").returncode != 0  # not a mammoth spot
    con = connect(tmp_path / "cli.db")
    rows = con.execute("""SELECT o.state, o.calf, o.minutes, n.resource, n.tier FROM observations o
                           JOIN nodes n ON n.id = o.node_id WHERE n.label = 'lake-1' ORDER BY o.id""").fetchall()
    assert [tuple(f) for f in rows] == [("harvested", 0, 4.0, "mammoth", 8), ("harvested", 1, None, "mammoth", 8),
                                         ("empty", None, None, "mammoth", 8), ("empty", None, None, "mammoth", 8)]
