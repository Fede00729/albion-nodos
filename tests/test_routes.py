import datetime as dt

import model as m
import routes
from conftest import T0, populate

ZONES = [("A", 5, "yellow"), ("B", 6, "red"), ("C", 7, "black"), ("D", 7, "black")]
CONNECTIONS = [("A", "B", 5), ("B", "C", 5), ("C", "D", 3), ("A", "D", 20)]


def test_shortest_distances_and_path(con):
    populate(con, ZONES, CONNECTIONS)
    dist, next_hop = routes.graph(con)
    assert dist["A"]["D"] == 13            # A-B-C-D (13) beats the direct one (20)
    assert routes.shortest_path(next_hop, "A", "D") == ["A", "B", "C", "D"]
    assert dist["D"]["A"] == 13


def nodes_and_obs():
    nodes, obs = [], []
    for z, enc in (("A", 0), ("B", 1), ("C", 3), ("D", 3)):
        for i in range(4):
            label = f"{z}{i}"
            nodes.append((z, label, "wood", 6))
            # each node: 3 cycles of ~30 min so there is an estimate, and it ends up full
            obs += [(label, 0, "harvested", enc), (label, 30, "harvested", enc),
                    (label, 61, "harvested", enc), (label, 92, "full", enc)]
    return nodes, obs


def test_prefers_valuable_zones_and_respects_time(con):
    nodes, obs = nodes_and_obs()
    populate(con, ZONES, CONNECTIONS, nodes, obs)
    now = T0 + dt.timedelta(minutes=95)
    plan = routes.plan_route(con, "A", 40, now=now)
    visited = [p[0] for p in plan["stops"]]
    assert "C" in visited and "D" in visited    # the black ones with .3
    assert plan["min"] <= 40
    last = plan["stops"][-1]
    assert last[1] + last[3] <= 40 + 1e-9


def test_round_trip_closes_the_route(con):
    nodes, obs = nodes_and_obs()
    populate(con, ZONES, CONNECTIONS, nodes, obs)
    plan = routes.plan_route(con, "A", 45, now=T0 + dt.timedelta(minutes=95), round_trip=True)
    assert plan["min"] <= 45
    assert plan["legs"][-1][-1] == "A"


def test_no_time_no_route(con):
    populate(con, ZONES, CONNECTIONS)
    assert routes.plan_route(con, "A", 1, now=T0)["stops"] == []


def test_avoids_freshly_harvested_nodes(con):
    populate(con, ZONES, CONNECTIONS,
           [("B", "b", "wood", 6), ("C", "c", "wood", 6)],
           [("b", 0, "harvested", 3), ("b", 30, "harvested", 3), ("b", 61, "harvested", 3),
            ("b", 92, "harvested", 3),                 # B just emptied
            ("c", 0, "harvested", 3), ("c", 30, "harvested", 3), ("c", 61, "harvested", 3)])
    ctx = routes.Context(con, T0 + dt.timedelta(minutes=93))
    assert ctx.value("B", 0)[0] < ctx.value("C", 0)[0]


def mammoths(con):
    # A is the base; B and C have mammoths (C farther away); D has none
    nodes = [("B", "b1", "mammoth", 8), ("B", "b2", "mammoth", 8), ("C", "c1", "mammoth", 8),
             ("A", "a-wood", "wood", 6)]
    return populate(con, ZONES, CONNECTIONS, nodes,
                  [("b1", 0, "harvested", 0), ("b2", 0, "harvested", 0), ("c1", 0, "harvested", 0)])


def test_gathering_ignores_mammoths_and_hunt_ignores_nodes(con):
    mammoths(con)
    rec = routes.Context(con, T0 + dt.timedelta(minutes=60))
    hunt = routes.Context(con, T0 + dt.timedelta(minutes=60), mode="hunt")
    assert "B" not in rec.nodes and "A" in rec.nodes
    assert set(hunt.nodes) == {"B", "C"}


def test_rare_mammoths_change_neither_the_circuit_nor_the_respawn(con):
    # Old White turns up at random: if it counted, the model would learn a respawn that does not exist
    mammoths(con)
    now = T0 + dt.timedelta(minutes=60)

    def result():
        c = routes.circuit(con, "A", 60, now=now)
        return c["zones"], c["kills_per_h"], len(m.load_observations(con))
    before = result()
    con.execute("INSERT INTO nodes (zone, label, resource, tier, kind) VALUES ('D', 'old', 'mammoth', 6, 'guardian')")
    con.execute("INSERT INTO observations (node_id, ts, state, calf) SELECT id, ?, 'harvested', 1 FROM nodes "
                "WHERE label = 'old'", (m.iso(T0),))
    assert before == result() and before[0]
    assert routes.current_calf_rate(con) is None  # its calf says nothing about the common mammoth


def test_a_4_is_ignored(con):
    # .4 resources are timed events: counting one as a harvest inflated the node and its whole color
    populate(con, ZONES, CONNECTIONS, [("B", "b", "wood", 6), ("C", "c", "wood", 6)],
             [("b", 0, "harvested", 0), ("c", 0, "harvested", 1)])
    now = T0 + dt.timedelta(minutes=60)
    before = [routes.Context(con, now).value(z, 0) for z in "BC"]
    con.execute("INSERT INTO observations (node_id, ts, state, enchantment) SELECT id, ?, 'harvested', 4 FROM nodes "
                "WHERE label = 'b'", (m.iso(T0 + dt.timedelta(minutes=30)),))
    assert [routes.Context(con, now).value(z, 0) for z in "BC"] == before


def test_hunt_circuit(con):
    mammoths(con)
    c = routes.circuit(con, "A", 90, now=T0 + dt.timedelta(minutes=60))
    assert "B" in c["zones"] and c["lap"] <= 90 and c["kills_per_h"] > 0
    assert c["legs"][0][0] == "A" and c["legs"][-1][-1] == "A"   # closes at the base
    short = routes.circuit(con, "A", 20, now=T0 + dt.timedelta(minutes=60))
    assert short["zones"] == ["B"]                                    # C (20 min there and back) does not fit
    assert routes.circuit(con, "A", 5, now=T0)["zones"] == []


def test_circuit_goes_first_where_there_are_more_mammoths(con):
    # A lap and its reverse kill the same per lap; "Many" comes later in the alphabet on purpose
    populate(con, [("Base", 8, "red"), ("Few", 8, "red"), ("Many", 8, "red")],
             [("Base", "Few", 4), ("Few", "Many", 4), ("Base", "Many", 4)],
             [("Few", "f1", "mammoth", 8), *[("Many", f"m{i}", "mammoth", 8) for i in range(4)]])
    assert routes.circuit(con, "Base", 90, now=T0)["zones"] == ["Many", "Few"]
