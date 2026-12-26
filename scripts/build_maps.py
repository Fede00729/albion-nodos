"""Generate the catalog of the game's maps for the page: web/maps.json and web/maps/<id>.json.

Static reference data, so that nobody has to type it: which materials and tiers can appear, where,
and which maps touch. It holds no gameplay data (times and sightings are still logged by hand).

Source: the game files published in https://github.com/ao-data/ao-bin-dumps. Only a part is needed:
  git clone --depth 1 --filter=blob:none --sparse https://github.com/ao-data/ao-bin-dumps.git /tmp/dumps
  cd /tmp/dumps && git sparse-checkout set --no-cone '/cluster/*.xml' /templates/GREEN/ /templates/RED/ \\
      /templates/DEAD/ /templates/NONE/ /resourcedistpresets.xml /rareresourcedistribution.xml \\
      /outlandsteleportationportals.xml /dynamicclusters.xml
Usage: python scripts/build_maps.py /tmp/dumps

How it finds what can appear in each spot:
  - The game marks each spot with its material and quality (HIDE_HIGH_NODE).
  - resourcedistpresets.xml says which tiers each quality gets, by biome, map tier and continent.
    Example: on a T6 steppe of the royal continent, high = T6, medium = T5 and low = T4.
The geometry (templates, rotated tiles, layers) follows Fede's own albion-mapas project.
"""
import json
import math
import pathlib
import re
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict

ROOT = pathlib.Path(__file__).resolve().parents[1]
WEB = ROOT / "web"

MATERIAL = {"WOOD": "wood", "ROCK": "stone", "ORE": "ore", "FIBER": "fiber", "HIDE": "hide"}
QUALITIES = ("high", "medium", "low")
SPOT = re.compile(r"^(WOOD|ORE|ROCK|FIBER|HIDE)_(LOW|MEDIUM|HIGH)_NODE$")
BIOME = {"FR": "forest", "ST": "steppe", "MN": "mountain", "SW": "swamp", "HL": "highland"}
PRESET_BIOME = {"MN": "MT"}  # the presets call mountains something else
OPEN = ("OPENPVP", "SAFEAREA", "PASSAGE", "STARTINGCITY", "TUNNEL")  # maps you travel through
EXCLUDED = ("DUNGEON", "CORRUPTED", "HIDEOUT", "PLAYERISLAND", "GUILDISLAND",
            "PLAYERCITY_BLACK_SMUGGLERSDEN")  # there are 35 dens and they all share one name
CELL = 6           # map units per grid cell: spots are drawn as areas, more detail only adds weight
GRID_ORIGIN, GRID_COLUMNS = -600, 200  # covers every map: -600 to 600 on both axes
MAMMOTH_TIER = 8   # on steppes, the T8 hide is the mammoth (T8_MOB_HIDE_STEPPE_MAMMOTH)
RARE_TIER = 6      # lowest map tier with T6 mammoths
GUARDIAN_BIOMES = ("forest", "steppe", "swamp")
PORTAL_CITY = {"0301": "Thetford", "1301": "Lymhurst", "2301": "Bridgewatch", "3301": "Martlock", "4301": "Fort Sterling"}
# What creatures drop is multiplied by the danger of the map (ClusterDangerBonusTypes in gamedata.xml:
# globalmoblootfactor x moblootfactor), so the calf chances of mobs.xml are only the base.
GLOBAL_LOOT = 0.9
LOOT = {"OPENPVP_YELLOW": 1.33, "OPENPVP_RED": 2.25, "OPENPVP_BLACK_1": 2.6, "OPENPVP_BLACK_2": 2.8,
        "OPENPVP_BLACK_3": 3.0, "OPENPVP_BLACK_4": 3.2, "OPENPVP_BLACK_5": 3.4, "OPENPVP_BLACK_6": 3.6}


def color(kind):
    if kind.startswith("TUNNEL"):
        return "avalon"
    if "CITY" in kind:
        return None
    for word, name in (("YELLOW", "yellow"), ("RED", "red"), ("BLACK", "black"), ("SAFE", "blue")):
        if word in kind:
            return name
    return None


def rotate(x, z, degrees):
    t = math.radians(degrees)
    return x * math.cos(t) + z * math.sin(t), -x * math.sin(t) + z * math.cos(t)


def position(el):
    p = (el.get("pos") or "0 0 0").split()
    return float(p[0]), float(p[-1])


class Geometry:
    """Resource spots of a map, from its templates and tiles."""

    def __init__(self, dumps):
        self.dumps = dumps
        self.templates = {}
        self.compounds = {}
        for ct in ET.parse(dumps / "cluster" / "tiles.xml").getroot().iter("compoundtile"):
            layers = {layer.get("id"): self._direct(layer.iter("tile")) for layer in ct.findall("layer")}
            base = self._direct(ct.findall("tile"))
            if ct.get("name") and (base or any(layers.values())):
                self.compounds[ct.get("name")] = (base, layers)

    @staticmethod
    def _direct(tiles):
        out = []
        for t in tiles:
            found = SPOT.match(t.get("name", ""))
            if found:
                out.append((MATERIAL[found[1]], found[2].lower(), *position(t)))
        return out

    def _template(self, folders, ref):
        for folder in folders:
            key = (folder, ref)
            if key not in self.templates:
                f = self.dumps / "templates" / folder / f"{ref}.template.xml"
                try:
                    self.templates[key] = ET.parse(f).getroot().find("tiles") if f.exists() else False
                except ET.ParseError:
                    self.templates[key] = False
            if self.templates[key] is not False:
                return self.templates[key]
        return None

    def _collect(self, el, active, out, ox, oz, turn):
        for ch in el:
            if ch.tag in ("layergroup", "tiles"):
                self._collect(ch, active, out, ox, oz, turn)
            elif ch.tag == "layer":
                if ch.get("id") in active or ch.get("name") in active:
                    self._collect(ch, active, out, ox, oz, turn)
            elif ch.tag == "tile":
                for material, quality, x, z in self._direct([ch]):
                    x, z = rotate(x, z, turn)
                    out.append((material, quality, ox + x, oz + z))
            elif ch.tag == "compoundtile" and ch.get("name") in self.compounds:
                base, layers = self.compounds[ch.get("name")]
                shown = ch.get("activelayers")
                points = base + [p for id_, ps in layers.items() if shown is None or id_ in shown.split() for p in ps]
                cx, cz = position(ch)
                for material, quality, x, z in points:
                    x, z = rotate(x, z, float(ch.get("roty", "0")))
                    x, z = rotate(x + cx, z + cz, turn)
                    out.append((material, quality, ox + x, oz + z))

    def spots(self, file, kind):
        path = self.dumps / "cluster" / file
        if not path.exists():
            return set()
        first = "RED" if "RED" in kind else "DEAD" if "BLACK" in kind else "GREEN"
        folders = [first] + [f for f in ("GREEN", "RED", "DEAD", "NONE") if f != first]
        out = []
        for instance in ET.parse(path).getroot().findall("templateinstance"):
            tiles = self._template(folders, instance.get("ref"))
            if tiles is not None:
                active = {a.get("id") for a in instance.findall("activelayer")}
                self._collect(tiles, active, out, *position(instance), float(instance.get("rot", "0")))
        return {(m, q, round(x), round(z)) for m, q, x, z in out}


def load_presets(dumps):
    """{preset name: {material: {quality: {tier: nodes the game hands out, highest tier first}}}}"""
    out = {}
    for p in ET.parse(dumps / "resourcedistpresets.xml").getroot().iter("preset"):
        table = defaultdict(dict)
        for level in p:
            for entry in level:
                if entry.tag.upper() in MATERIAL and int(entry.get("amount")) > 0:
                    amounts = table[MATERIAL[entry.tag.upper()]].setdefault(level.tag, {})
                    tier = int(entry.get("tier"))
                    amounts[tier] = amounts.get(tier, 0) + int(entry.get("amount"))
        out[p.get("name")] = {m: {q: dict(sorted(t.items(), reverse=True)) for q, t in qs.items()} for m, qs in table.items()}
    return out


def tiers_for(presets, file, tier):
    """The preset of a map comes from its file name: 2357_WRL_ST_AUTO_T8_MOR_OUT_Q5.cluster.xml"""
    parts = file.split(".")[0].split("_")
    biome = next((p for p in parts if p in BIOME), None)
    if biome is None:
        return {}
    biome = PRESET_BIOME.get(biome, biome)
    place = "HBS" if "HBS" in parts else "WLD"
    if "OUT" in parts:
        quality = parts[-1] if re.fullmatch(r"Q\d", parts[-1]) else "Q1"
        return presets.get(f"T{tier}_{biome}_OUT_{place}_{quality}", {})
    return presets.get(f"T{tier}_{biome}_ROY_{place}", {})


def load_portals(dumps):
    """{map id: city whose S.A.F.E. Portal can send you there}"""
    return {d.get("cluster"): PORTAL_CITY[p.get("cluster")]
            for p in ET.parse(dumps / "outlandsteleportationportals.xml").getroot().iter("portal") for d in p}


def load_sources(dumps):
    """{map file: [[x, z, "small" or "medium"]]}: places where the game may put a group of nodes of one
    material, marked on the in-game minimap for 24 hours (dynamictemplates.xml). Safe maps never get one."""
    return {c.get("name"): [[*map(round, position(s)), s.get("size")] for s in c]
            for c in ET.parse(dumps / "dynamicclusters.xml").getroot()}


def load_enchant(dumps):
    """{distribution: {tier or "*": [P(.0), P(.1), P(.2), P(.3)]}}"""
    out = {}
    for d in ET.parse(dumps / "rareresourcedistribution.xml").getroot():
        table = {}
        for t in d.findall("Tier"):
            weights = {int(r.get("state")): int(r.get("weight")) for r in t.findall("RareState")}
            total = sum(weights.values())
            table[t.get("value", "*")] = [round(weights.get(k, 0) / total, 5) for k in range(4)]
        out[d.get("name")] = table
    return out


def build(dumps):
    dumps = pathlib.Path(dumps)
    presets, geometry, portals = load_presets(dumps), Geometry(dumps), load_portals(dumps)
    sources = load_sources(dumps)
    clusters = [c for c in ET.parse(dumps / "cluster" / "world.xml").getroot().iter("cluster")
                if c.get("file") and c.get("enabled") == "true" and "Test" not in c.get("displayname")]
    name_of = {c.get("id"): c.get("displayname") for c in clusters}
    exits = {}
    for c in clusters:
        found = []
        for e in c.iterfind("exits/exit"):
            x, z = position(e)
            found.append([round(x), round(z), name_of.get(e.get("targetid", "").split("@")[-1])])
        exits[c.get("id")] = found
    keep = {c.get("displayname"): c for c in clusters if c.get("type").startswith(OPEN)}
    reached = {n for c in keep.values() for *_, n in exits[c.get("id")]}
    for c in clusters:  # cities you can walk into
        if c.get("displayname") in reached and not c.get("type").startswith(EXCLUDED):
            keep.setdefault(c.get("displayname"), c)

    neighbors = {name: set() for name in keep}
    for name, c in keep.items():
        if c.get("type").startswith("TUNNEL"):  # the roads change place all the time
            continue
        for *_, other in exits[c.get("id")]:
            if other in keep and other != name:
                neighbors[name].add(other)
                neighbors[other].add(name)

    maps, details = [], {}
    for name, c in sorted(keep.items()):
        file, kind = c.get("file"), c.get("type")
        code = re.search(r"_([A-Z]{2})_[A-Z]+_T(\d)", file)
        tier = int(code[2]) if code else 0
        row = {"name": name, "tier": tier, "color": color(kind), "biome": BIOME.get(code[1]) if code else None,
               "enchant": c.get("rareresourcedistribution"), "resources": [], "neighbors": sorted(neighbors[name])}
        maps.append(row)
        if kind.startswith("TUNNEL"):  # their materials come listed, without fixed spots
            listed = {r.get("name") for r in c.iter("resource") if r.get("tier") != "1"}
            row["resources"] = [m for k, m in MATERIAL.items() if k in listed]
            continue
        tiers = tiers_for(presets, file, tier)
        spots = defaultdict(lambda: defaultdict(list))
        for material, quality, x, z in sorted(geometry.spots(file, kind)):
            if quality in tiers.get(material, {}):  # otherwise nothing can appear there
                spots[material][quality].append((x, z))
        row["resources"] = [m for m in MATERIAL.values() if m in spots]
        kinds = mammoth_kinds(row, any(MAMMOTH_TIER in tiers["hide"][q] for q in spots.get("hide", {})))
        if spots and kinds:
            row["resources"].append("mammoth")
            row["mammoths"] = kinds
            row["loot"] = round(GLOBAL_LOOT * LOOT[kind], 3)
        if spots:
            row["id"] = c.get("id")
            if row["id"] in portals:
                row["portal"] = portals[row["id"]]
            x0, z0 = map(float, c.get("minimapBoundsMin").split())
            x1, z1 = map(float, c.get("minimapBoundsMax").split())
            details[row["id"]] = {
                "bounds": [x0, z0, x1, z1], "roads": roads(c),
                "exits": [[x, z, n if n in keep else None] for x, z, n in exits[row["id"]]],  # None: a dungeon
                "grid": [GRID_ORIGIN, CELL, GRID_COLUMNS],
                "spots": {m: {q: to_grid(points) for q, points in qs.items()} for m, qs in spots.items()},
                "tiers": {m: {q: list(tiers[m][q]) for q in spots[m]} for m in spots},
                "sources": sources.get(file.split(".")[0], []) if row["color"] in ("yellow", "red", "black") else [],
                "counts": {m: {q: list(tiers[m][q].values()) for q in spots[m]} for m in spots}}
    return maps, details


def mammoth_kinds(row, t8_hide):
    """Kinds of mammoth a map can have. The places of the rare ones are not in the files, only the rules:
      ancient   T8_MOB_TREASURE_ANCIENTMAMMOTH in treasuredistribution.xml (Outlands, T8 steppe)
      aspect    MINIGUARDIAN_STEPPE in randomspawnbehaviors.xml (steppe, T6 to T8)
      guardian  RESOURCE_GUARDIAN in treasuredistribution.xml (Outlands, T6 to T8, three biomes)"""
    steppe, black = row["biome"] == "steppe", row["color"] == "black"
    high = row["tier"] >= RARE_TIER
    return [kind for kind, here in (
        ("common", steppe and t8_hide), ("ancient", steppe and black and row["tier"] == MAMMOTH_TIER),
        ("aspect", steppe and high), ("guardian", black and high and row["biome"] in GUARDIAN_BIOMES)) if here]


def to_grid(points):
    """Sorted cell numbers stored as differences, which takes a tenth of the space of coordinates."""
    cells = sorted({(z - GRID_ORIGIN) // CELL * GRID_COLUMNS + (x - GRID_ORIGIN) // CELL for x, z in points})
    return [b - a for a, b in zip([0] + cells, cells)]


def roads(cluster):
    el = cluster.find("roads")
    if el is None or not el.get("nodes") or not el.get("links"):
        return []
    points = [[round(float(v)) for v in p.split()] for p in el.get("nodes").split(";") if p.strip()]
    links = [[int(v) for v in pair.split()] for pair in el.get("links").split(";") if pair.strip()]
    return [points[a] + points[b] for a, b in links if a < len(points) and b < len(points)]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    maps, details = build(sys.argv[1])
    compact = dict(ensure_ascii=False, separators=(",", ":"))
    (WEB / "maps.json").write_text("[\n" + ",\n".join(json.dumps(m, **compact) for m in maps) + "\n]\n", encoding="utf-8")
    (WEB / "enchant.json").write_text(json.dumps(load_enchant(pathlib.Path(sys.argv[1])), **compact) + "\n", encoding="utf-8")
    # where every map connects, in one file, to know how long it takes to go from one to another
    exits = {m["name"]: [e for e in details[m["id"]]["exits"] if e[2]] for m in maps if m.get("id") in details}
    (WEB / "travel.json").write_text(json.dumps(exits, **compact) + "\n", encoding="utf-8")
    (WEB / "maps").mkdir(exist_ok=True)
    for id_, d in details.items():
        (WEB / "maps" / f"{id_}.json").write_text(json.dumps(d, **compact) + "\n", encoding="utf-8")
    print(f"{len(maps)} maps, {len(details)} with resource spots")


if __name__ == "__main__":
    main()
