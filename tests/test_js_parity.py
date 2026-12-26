"""The page (web/model.js) must compute the same as Python.
Generates data with the simulator, computes in both languages and compares. Needs Node >= 18."""
import datetime as dt
import json
import shutil
import subprocess

import pytest

import model as m
import routes
import simulator as sim
from conftest import ROOT

pytestmark = [pytest.mark.slow,
              pytest.mark.skipif(shutil.which("node") is None, reason="Node is not installed")]


REAL_MAPS = ["Roastcorpse Steppe", "Mardale", "Sunfang Dawn", "Steppe Cross"]  # different enchantment odds


@pytest.fixture(scope="module", params=["made-up maps", "real maps"])
def case(request, tmp_path_factory):
    d = tmp_path_factory.mktemp("parity")
    world = sim.World(3)
    if request.param == "real maps":
        rename_zones(world, REAL_MAPS)
    con = sim.new_db(d / "p.db")
    world.build(con)
    sim.populate(con, world, 3, 3, strategy="measurement")
    network = routes.graph(con)
    hunt_start = sorted({nd.zone for nd in world.nodes if nd.is_mammoth})[0]
    for h in (2, 9, 15):
        world.session(con, "hunt_free", hunt_start, sim.START + dt.timedelta(days=3, hours=h), 60, network=network)
    # a rare mammoth that both sides must leave out of the respawn, the circuit and the calf rate
    rare = con.execute("INSERT INTO nodes (zone, label, resource, tier, kind) VALUES (?, 'old', 'mammoth', 6, 'guardian')", (hunt_start,)).lastrowid
    con.execute("INSERT INTO observations (node_id, ts, state, enchantment, calf) VALUES (?, ?, 'harvested', 0, 1)", (rare, m.iso(sim.START)))
    # and an old .4 entry, which was a timed event and not the node
    con.execute("INSERT INTO observations (node_id, ts, state, enchantment) SELECT id, ?, 'harvested', 4 FROM nodes "
                "WHERE resource != 'mammoth' LIMIT 1", (m.iso(sim.START + dt.timedelta(days=2)),))
    con.commit()
    rows = m.load_observations(con)
    now = max(m.parse_ts(r["ts"]) for r in rows) + dt.timedelta(minutes=7)
    data = {
        "now": m.iso(now), "start": world.zones[0][0],
        "zones": [dict(r) for r in con.execute("SELECT name, tier, color FROM zones ORDER BY rowid")],
        "connections": [dict(r) for r in con.execute("SELECT * FROM connections ORDER BY rowid")],
        "nodes": [dict(r) for r in con.execute("SELECT id, zone, label, resource, tier, kind FROM nodes ORDER BY id")],
        "obs": [dict(r) for r in con.execute(
            "SELECT node_id, ts, state, enchantment, calf FROM observations ORDER BY id")],
        "catalog": m.load_catalog(),
        "groups": sorted({(r["resource"], r["tier"]) for r in rows}),
    }
    f = d / "datos.json"
    f.write_text(json.dumps(data))
    js = json.loads(subprocess.run(["node", str(ROOT / "tests" / "parity.mjs"), str(f)],
                                   capture_output=True, text=True, check=True).stdout)
    return con, data, now, js


def rename_zones(world, names):
    new = dict(zip((z for z, *_ in world.zones), names))
    rename = lambda z: new.get(z, z)
    world.zones = [(rename(z), t, c) for z, t, c in world.zones]
    world.edges = {(rename(a), rename(b)): w for (a, b), w in world.edges.items()}
    world.neighbors = {rename(z): [rename(x) for x in ns] for z, ns in world.neighbors.items()}
    world.by_zone = {rename(z): ns for z, ns in world.by_zone.items()}
    for nd in world.nodes:
        nd.zone = rename(nd.zone)


def test_enchantment_weights(case):
    con, data, now, js = case
    ctx = routes.Context(con, now)
    real = [z for z in ctx.nodes if z in REAL_MAPS]
    for zone, ns in ctx.nodes.items():
        for label, *_, w, _ in ns:
            nid = con.execute("SELECT id FROM nodes WHERE zone = ? AND label = ?", (zone, label)).fetchone()[0]
            assert js["weights"][str(nid)] == pytest.approx(w)
    assert not real or len({round(ns[0][-2], 6) for z, ns in ctx.nodes.items() if z in real}) > 1


def test_windows_and_competition(case):
    con, data, now, js = case
    rows = m.load_observations(con, until=now)
    res = m.summarize_respawn(m.respawn_intervals(rows))
    for rec, tier in data["groups"]:
        (lo, hi), source = m.estimate(res, rec, tier)
        (jlo, jhi), jsource = js["windows"][f"{rec}|{tier}"]
        assert source == jsource and lo == pytest.approx(jlo) and hi == pytest.approx(jhi)
    pmax = m.p_max_by_color(rows, res)
    assert {f"{f}|{c}": p for (f, c), p in pmax.items()} == pytest.approx(js["pmax"])


def test_probabilities_by_node(case):
    con, data, now, js = case
    ctx = routes.Context(con, now)
    for zone in ctx.nodes:
        for label, p in ctx.details(zone, 0):
            nid = con.execute("SELECT id FROM nodes WHERE zone = ? AND label = ?", (zone, label)).fetchone()[0]
            assert js["probs"][str(nid)] == pytest.approx(p)


def test_route_and_circuit(case):
    con, data, now, js = case
    plan = routes.plan_route(con, data["start"], 60, now=now, round_trip=True)
    assert [p[0] for p in plan["stops"]] == js["plan"]["zones"]
    assert plan["value"] == pytest.approx(js["plan"]["value"])
    for z in data["zones"]:  # from every zone, so that ties between laps are covered too
        c, jc = routes.circuit(con, z["name"], 90, now=now), js["circuits"][z["name"]]
        assert c["zones"] == jc["zones"] and c["zones"]
        assert c["kills_per_h"] == pytest.approx(jc["kills_per_h"]) and c["lap"] == pytest.approx(jc["lap"])


def test_calf_rate(case):
    con, data, now, js = case
    k, c = con.execute("""SELECT COUNT(*), COALESCE(SUM(o.calf), 0) FROM observations o JOIN nodes n
                          ON n.id = o.node_id WHERE n.resource = 'mammoth' AND COALESCE(n.kind, 'common') = 'common'
                          AND o.state = 'harvested'""").fetchone()
    assert list(m.calf_rate(k, c)) == pytest.approx(js["rate"])


def test_same_mammoths(case):
    assert {k: list(v) for k, v in m.MAMMOTHS.items()} == case[3]["mammoths"]
