"""Route inside a map (web/sweep.js) and the data it uses. How good it is: scripts/evaluate_sweep.mjs."""
import json
import shutil
import subprocess
from collections import Counter

import pytest

from conftest import ROOT

MAPS = json.loads((ROOT / "web" / "maps.json").read_text(encoding="utf-8"))
EXITS = json.loads((ROOT / "web" / "travel.json").read_text(encoding="utf-8"))
needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="Node is not installed")


def run(body):
    script = f"""
      import {{ readFileSync }} from "node:fs";
      import {{ decode }} from "{(ROOT / 'web' / 'mapview.js').as_uri()}";
      import * as S from "{(ROOT / 'web' / 'sweep.js').as_uri()}";
      const read = (f) => JSON.parse(readFileSync("{(ROOT / 'web').as_posix()}/" + f));
      const map = decode(read("maps/2357.json")), g = S.gridOf(map), exits = read("travel.json");
      const ore = S.fieldOf(map, g, (r, t) => (r === "ore" && t === 8 ? {{ value: 1, p: 0.5, seconds: 60 }} : null));
      console.log(JSON.stringify((() => {{ {body} }})()));"""
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", script],
                                     capture_output=True, text=True, check=True).stdout)


def test_every_portal_city_has_its_43_maps():
    cities = Counter(m["portal"] for m in MAPS if "portal" in m)
    assert set(cities.values()) == {43} and len(cities) == 5
    assert all(m["color"] == "black" for m in MAPS if "portal" in m)


def test_exits_work_both_ways():
    for a, doors in EXITS.items():
        for _, _, b in doors:
            assert b not in EXITS or any(e[2] == a for e in EXITS[b]), (a, b)


@needs_node
def test_the_field_adds_up_to_the_nodes_the_game_hands_out():
    # 20 T8 ore nodes in Sunfang Dawn, half of them there
    assert run("return ore.found.reduce((a, b) => a + b, 0)") == pytest.approx(10)


@needs_node
def test_route_fits_the_time_and_ends_where_it_is_asked():
    r = run("""const at = [-300, 100], end = [378, -140];
      return [5, 12, 25].map((minutes) => [minutes, S.planSweep(g, ore, { start: at, minutes }), S.planSweep(g, ore, { start: at, end, minutes })]);""")
    found = []
    for minutes, free, ended in r:
        assert free["minutes"] <= minutes + 0.01 and ended["minutes"] <= minutes + 0.01
        assert free["path"][0] == ended["path"][0] == [-300, 100] and ended["path"][-1] == [378, -140]
        assert free["value"] >= ended["value"] * 0.95
        found.append(free["found"])
    assert found == sorted(found) and found[0] < found[-1] <= 10


@needs_node
def test_looking_for_something_that_can_be_anywhere_covers_the_whole_map():
    share = run("""const even = S.fieldOf(map, g, () => null, { even: 1 });
      return [S.planSweep(g, even, { start: [0, 0], minutes: 10 }).share, S.planSweep(g, even, { start: [0, 0], minutes: 30 }).share];""")
    assert share[0] > 0.5 and share[1] > 0.98


@needs_node
def test_logged_nodes_attract_the_route():
    r = run("""const known = [{ x: 200, z: 200, value: 1, p: 0.9, seconds: 60 }], f = S.fieldOf(map, g, () => null, { known });
      return S.planSweep(g, f, { start: [-300, -200], minutes: 10 });""")
    assert r["found"] == pytest.approx(0.9) and r["path"][-1] != [-300, -200]


@needs_node
def test_travel_between_maps():
    there, back, same = run("""const a = [100, 50], b = [-200, 80];
      return [S.travelTo(exits, "Sunfang Dawn", a, "Dryvein End", b), S.travelTo(exits, "Dryvein End", b, "Sunfang Dawn", a), S.travelTo(exits, "Sunfang Dawn", a, "Sunfang Dawn", a)];""")
    assert there["maps"] == back["maps"][::-1] == ["Sunfang Dawn", "Sunfang Approach", "Dryvein End"]
    assert there["seconds"] == pytest.approx(back["seconds"]) and same["seconds"] == 0
    for a, b in zip(there["maps"], there["maps"][1:]):
        assert any(e[2] == b for e in EXITS[a])


@needs_node
def test_taking_a_stop_out_does_not_make_the_route_longer_than_the_time():
    # the direct way can go by nodes that the detour skipped, and harvesting them also takes time
    minutes = run("""const maps = read("maps.json"), out = [];
      for (const name of ["Deepwood Pines", "Razorrock Edge", "Southgrove Thicket", "Drybasin Oasis"]) {
        const row = maps.find((m) => m.name === name), there = decode(read(`maps/${row.id}.json`)), grid = S.gridOf(there);
        const field = S.fieldOf(there, grid, (r, t) => (t >= row.tier - 1 ? { value: 1, p: S.presence(r, t), seconds: S.nodeSeconds(t) } : null));
        for (const k of [0, 500, 1500]) { const s = there.spots[k % there.spots.length]; out.push(S.planSweep(grid, field, { start: [s.x, s.z], minutes: 20 }).minutes); }
      }
      return out;""")
    assert max(minutes) <= 20.01


@needs_node
def test_marked_sources_have_the_nodes_the_game_puts_there():
    small, unknown, medium, points = run("""return [S.sourceNodes("small", 8, 7), S.sourceNodes("small", 8), S.sourceNodes("medium", 8), S.sourcePoints({ x: 0, z: 0, size: "medium" })];""")
    assert small == {"7": 10} and sum(unknown.values()) == pytest.approx(10)
    assert medium == {"8": 6, "7": 11, "6": 23} and len(points) == 40
    for tier in "5678":
        assert run(f"""return [S.sourceNodes("small", {tier}), S.sourceNodes("medium", {tier})].map((n) => Object.values(n).reduce((a, b) => a + b, 0))""") == [pytest.approx(10), 40]


@needs_node
def test_the_route_passes_by_what_somebody_marked():
    r = run("""const out = [];
      for (const [x, z, size] of read("maps/2357.json").sources) {
        const source = { x, z, size }, points = S.sourcePoints(source), grid = S.gridOf({ ...map, spots: [...map.spots, ...points] });
        const f = S.fieldOf(map, grid, (r, t) => (t === 8 ? { value: 16, p: S.presence(r, t), seconds: 85 } : null), { known: points.map((p) => ({ ...p, value: 1, p: 0.05, seconds: 60 })) });
        const plan = S.planSweep(grid, S.prefer(f, grid, [source]), { start: [100, 50], end: [100, 50], minutes: 20 });
        out.push([S.passes(plan.path, source), plan.minutes, plan.found]);
      }
      return out;""")
    assert len(r) == 5
    for passes, minutes, found in r:
        assert passes and minutes <= 20.01 and 0 < found < 60


@needs_node
def test_tool_speed():
    same, better, much_better, worse, impossible = run("return [S.nodeSeconds(6), S.nodeSeconds(6, 7), S.nodeSeconds(4, 8), S.nodeSeconds(7, 6), S.nodeSeconds(8, 6)];")
    assert impossible is None and better < same
    assert worse == pytest.approx(10 + 10 * 4 * 1.5) and much_better == pytest.approx(10 + 4 * 2 * 0.25)


@needs_node
def test_a_group_too_big_for_the_time_is_not_left_out():
    # ten mammoths take half an hour: with ten minutes, go anyway and kill the ones that fit
    passes, minutes, found = run("""const source = { x: 300, z: 140, size: "small" }, points = S.sourcePoints(source), grid = S.gridOf({ ...map, spots: [...map.spots, ...points] });
      const known = S.inTime(points.map((p) => ({ ...p, value: 16, p: 0.5, seconds: 180 })), 300);
      const plan = S.planSweep(grid, S.prefer(S.fieldOf(map, grid, () => null, { known }), grid, [source]), { start: [100, 50], minutes: 10 });
      return [S.passes(plan.path, source), plan.minutes, plan.found];""")
    assert passes and minutes <= 10.01 and 1 < found < 2


@needs_node
def test_does_not_cross_the_whole_map_for_almost_nothing():
    # with 30 minutes for the few T8 ore nodes, it went up and down the empty parts of the map
    short, long, everything = run("""const f = S.fieldOf(map, g, (r, t) => (r === "ore" && t === 8 ? { value: 16, p: S.presence(r, t), seconds: S.nodeSeconds(t) } : null));
      const at = [-220, -150], go = (minutes, worth) => S.planSweep(g, f, { start: at, end: at, minutes, worth });
      return [go(20, S.WORTH), go(45, S.WORTH), go(45, 0)];""")
    assert long["minutes"] < 15 and long["meters"] < everything["meters"] / 2
    assert long["found"] > 0.93 * everything["found"] and long["found"] == pytest.approx(short["found"], rel=0.02)


@needs_node
def test_short_visit_to_a_rich_map_uses_the_time():
    # anywhere near the door there was more than five minutes of work, so nothing fitted and it stayed still
    r = run("""const out = [];
      for (const name of ["Whitebank Cross", "Drytop Pillars", "Gravemound Hills"]) {
        const row = read("maps.json").find((m) => m.name === name), there = decode(read(`maps/${row.id}.json`)), grid = S.gridOf(there), door = there.exits.find((e) => e[2]);
        const f = S.fieldOf(there, grid, (r, t) => (t >= row.tier - 1 ? { value: 2 ** (t - 4), p: S.presence(r, t), seconds: S.nodeSeconds(t) } : null));
        const p = S.planSweep(grid, f, { start: [door[0], door[1]], end: [door[0], door[1]], minutes: 5, worth: S.WORTH });
        out.push([p.minutes, p.found, p.meters]);
      }
      return out;""")
    for minutes, found, meters in r:
        assert 3.5 < minutes <= 5.01 and found > 2 and meters > 50
