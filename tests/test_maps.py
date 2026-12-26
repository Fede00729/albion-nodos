"""Catalog of the game's maps (web/maps.json) and its search (web/maps.js)."""
import json
import shutil
import subprocess

import pytest

from conftest import ROOT
from db import COLORS, MAMMOTH_KINDS, RESOURCES

MAPS = json.loads((ROOT / "web" / "maps.json").read_text(encoding="utf-8"))
BY_NAME = {m["name"]: m for m in MAPS}


def test_catalog_only_has_values_the_database_accepts():
    assert len(BY_NAME) == len(MAPS) > 800
    for m in MAPS:
        assert m["color"] in (*COLORS, None) and set(m["resources"]) <= set(RESOURCES)
        for n in m["neighbors"]:
            assert m["name"] in BY_NAME[n]["neighbors"], (m["name"], n)


def test_known_map():
    assert BY_NAME["Roastcorpse Steppe"] == {
        "name": "Roastcorpse Steppe", "tier": 6, "color": "red", "biome": "steppe", "enchant": "RED2",
        "resources": ["ore", "fiber", "hide", "mammoth"], "mammoths": ["aspect"], "loot": 2.025, "id": "2203", "neighbors": ["Caerleon", "Deadvein Gully", "Mardale", "Redstone Pass"]}


def test_every_drawn_map_has_the_three_materials_of_its_biome():
    drawn = [m for m in MAPS if "id" in m]
    by_biome = {b: {tuple(r for r in m["resources"] if r != "mammoth") for m in drawn if m["biome"] == b}
                for b in {m["biome"] for m in drawn}}
    assert len(drawn) > 350 and len(by_biome) == 5
    assert all(len(kinds) == 1 and len(next(iter(kinds))) == 3 for kinds in by_biome.values()), by_biome


def test_kinds_of_mammoth_by_map():
    kinds = {m["name"]: m.get("mammoths", []) for m in MAPS}
    assert all(bool(m.get("mammoths")) == ("mammoth" in m["resources"]) for m in MAPS)
    common = [m for m in MAPS if "common" in m.get("mammoths", [])]
    assert len(common) == 7 and all(m["biome"] == "steppe" and m["tier"] == 8 for m in common)
    assert kinds["Sunfang Dawn"] == ["common", "ancient", "aspect", "guardian"]  # the game file counts 22 common there
    assert kinds["Roastcorpse Steppe"] == ["aspect"]  # T6 red steppe: T6 mammoths are not only on T8 maps
    assert kinds["Mardale"] == []
    guardian = [m for m in MAPS if "guardian" in m.get("mammoths", [])]
    assert {m["biome"] for m in guardian} == {"forest", "steppe", "swamp"} and min(m["tier"] for m in guardian) == 6
    assert set().union(*kinds.values()) == set(MAMMOTH_KINDS)
    # guardians only spawn in the Outlands, and what drops grows with the danger of the map
    assert all(m["color"] == "black" for m in guardian)
    loot = {m["name"]: m["loot"] for m in MAPS if "mammoths" in m}
    assert (loot["Roastcorpse Steppe"], loot["Sunfang Dawn"]) == (2.025, 3.06) and len(loot) == 114


def test_drawings_match_the_catalog():
    enchant = json.loads((ROOT / "web" / "enchant.json").read_text(encoding="utf-8"))
    for m in MAPS:
        if "id" not in m:
            continue
        d = json.loads((ROOT / "web" / "maps" / f"{m['id']}.json").read_text(encoding="utf-8"))
        assert set(d["spots"]) == set(m["resources"]) - {"mammoth"} and m["enchant"] in enchant
        assert {"bounds", "exits", "roads", "grid", "spots", "tiers"} <= set(d)
        assert {n for *_, n in d["exits"] if n} <= set(BY_NAME)  # tapping an exit goes to that map
        for material, levels in d["spots"].items():
            for quality in levels:
                assert d["tiers"][material][quality] and max(d["tiers"][material][quality]) <= m["tier"]


def test_places_of_the_resource_sources():
    read = lambda id_: json.loads((ROOT / "web" / "maps" / f"{id_}.json").read_text(encoding="utf-8"))
    assert [220, -290, "medium"] in read("2357")["sources"] and len(read("2357")["sources"]) == 5
    for m in MAPS:
        if "id" not in m:
            continue
        d = read(m["id"])
        x0, z0, x1, z1 = d["bounds"]
        assert all(x0 <= x <= x1 and z0 <= z <= z1 and size in ("small", "medium") for x, z, size in d["sources"]), m["name"]
        assert not d["sources"] or (m["color"] in ("yellow", "red", "black") and 5 <= m["tier"] <= 8)


def run_js(code):
    script = f"""
      import {{ readFileSync }} from "node:fs";
      import * as X from {json.dumps((ROOT / "web" / "maps.js").as_uri())};
      import * as V from {json.dumps((ROOT / "web" / "mapview.js").as_uri())};
      const maps = X.index(JSON.parse(readFileSync({json.dumps(str(ROOT / "web" / "maps.json"))}, "utf8")));
      console.log(JSON.stringify({code}));"""
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", script],
                                     capture_output=True, text=True, check=True).stdout)


needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="Node is not installed")


@needs_node
@pytest.mark.parametrize("text, name", [
    ("Roastcorpse Steppe", "Roastcorpse Steppe"), ("roscorps step", "Roastcorpse Steppe"),
    ("mardal", "Mardale"), ("kerleon", "Caerleon"), ("deadvein guly", "Deadvein Gully")])
def test_search_forgives_typos(text, name):
    assert run_js(f"X.searchMaps(maps, {json.dumps(text)}).map((m) => m.name)")[0] == name


@needs_node
def test_search_without_matches():
    assert run_js('[X.searchMaps(maps, "x"), X.searchMaps(maps, "zzzzqqqq")]') == [[], []]


@needs_node
def test_drawn_map_knows_what_can_appear_where_you_tap():
    script = """(() => {
      const map = V.decode(JSON.parse(readFileSync(DRAWING, "utf8")));
      const high = map.spots.find((s) => s.resource === "hide" && s.quality === "high");
      const p = V.projection(map.bounds, { k: 3, x: 40, z: -25 }, 380), screen = p.toScreen(high.x, high.z);
      return { tiers: map.tiers.hide, here: V.optionsAt(map.spots, high.x, high.z, 1),
               outside: V.optionsAt(map.spots, 5000, 5000, 20), back: p.toMap(...screen), spot: [high.x, high.z] };
    })()""".replace("DRAWING", json.dumps(str(ROOT / "web" / "maps" / "2203.json")))
    got = run_js(script)
    assert got["tiers"] == {"high": [6], "medium": [5], "low": [4]}   # T6 steppe of the royal continent
    assert {"resource": "hide", "tier": 6} in got["here"] and got["outside"] == []
    assert got["back"] == pytest.approx(got["spot"])                  # screen and map agree, even zoomed in


@needs_node
def test_missing_crossings():
    zones = '[{name: "Mardale"}, {name: "Roastcorpse Steppe"}, {name: "Caerleon"}, {name: "Made up"}]'
    known = '[{zone_a: "Roastcorpse Steppe", zone_b: "Caerleon", minutes: 3}]'
    got = run_js(f'X.missingCrossings(maps, {zones}, {known}, "Roastcorpse Steppe")')
    assert got == [["Roastcorpse Steppe", "Mardale"]]


@needs_node
def test_exit_names_do_not_overlap():
    # the four exits of Roastcorpse Steppe on a 380 px phone: two names used to be written on top of each other
    d = json.loads((ROOT / "web" / "maps" / "2203.json").read_text(encoding="utf-8"))
    labels = run_js(f"""(() => {{
      const map = V.decode({json.dumps(d)}), p = V.projection(map.bounds, V.fullView(map.bounds), 380);
      return V.placeLabels(map.exits.map(([x, z, name]) => {{
        const [sx, sy] = p.toScreen(x, z);
        return {{ x: sx, y: sy, width: name ? name.length * 7 : 0 }};
      }}), 380, p.height);
    }})()""")
    shown = [b for b in labels if b]
    assert len(shown) == 4 and all(0 <= b["x"] and b["x"] + b["width"] <= 380 for b in shown)
    for i, a in enumerate(shown):
        for b in shown[i + 1:]:
            assert abs(a["y"] - b["y"]) >= 17 or a["x"] + a["width"] <= b["x"] or b["x"] + b["width"] <= a["x"]
