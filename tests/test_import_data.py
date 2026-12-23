import json
import sqlite3

import pytest

import import_data
import model as m
import routes
import simulator as sim
from conftest import ROOT
from db import connect


def test_import_page_export(tmp_path):
    data = json.loads((ROOT / "web" / "demo.json").read_text(encoding="utf-8"))
    # Supabase format: milliseconds and time zone, plus one session
    data["obs"][0]["ts"] = data["obs"][0]["ts"].replace("+00:00", ".123+00:00")
    data["sessions"] = [dict(id=1, started_at=data["obs"][0]["ts"], ended_at=data["obs"][-1]["ts"],
                              strategy="hunt_free", player="demo@ejemplo.com")]
    con, n_obs, n_ses = import_data.load_export(data, tmp_path / "c.db")
    assert n_obs == len(data["obs"]) and n_ses == 1
    rows = m.load_observations(con)
    assert all(r["ts"].endswith("+00:00") and "." not in r["ts"] for r in rows)
    assert con.execute("SELECT COUNT(DISTINCT player) FROM observations").fetchone()[0] == 2
    # the Python tools work on the imported data
    mam = sorted({n["zone"] for n in data["nodes"] if n["resource"] == "mammoth"})[0]
    assert routes.circuit(con, mam, 90, now=m.parse_ts(rows[-1]["ts"]))["zones"]
    _, only, _ = import_data.load_export(data, tmp_path / "d.db", player="AMIGO@ejemplo.com")
    assert 0 < only < n_obs


EMPTY = {"zones": [], "connections": [], "nodes": [], "obs": []}


@pytest.mark.parametrize("generate", [lambda p: import_data.load_export(EMPTY, p), sim.new_db])
def test_never_overwrites_a_database_with_own_data(tmp_path, generate):
    own = tmp_path / "albion.db"
    con = connect(own)
    con.execute("INSERT INTO zones VALUES ('Mine', 6, 'red')")
    con.commit()
    con.close()
    with pytest.raises(SystemExit):
        generate(own)
    assert sqlite3.connect(own).execute("SELECT name FROM zones").fetchall() == [("Mine",)]
    # nor a file that is not a database
    other = tmp_path / "notas.txt"
    other.write_text("not a database, but important " * 20)
    with pytest.raises(SystemExit):
        generate(other)
    assert other.read_text().startswith("not a database")


def test_reimport_replaces_the_generated_database(tmp_path):
    dest = tmp_path / "shared.db"
    data = dict(EMPTY, zones=[{"name": "A"}])
    import_data.load_export(data, dest)[0].close()
    con, *_ = import_data.load_export(data, dest)
    assert con.execute("SELECT COUNT(*) FROM zones").fetchone()[0] == 1
