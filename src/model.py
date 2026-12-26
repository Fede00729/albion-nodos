"""Shared logic: respawn estimation, current state of each node and the probability of
finding it full. Used by analysis.py, routes.py and validate.py.

Core idea ("interval-censored" data):
  after a 'harvested' at t0, each 'empty' at t1 says "it takes MORE than t1-t0"
  and the first 'full'/'harvested' at t2 says "it takes LESS than t2-t0".

Beware of a bias: if another player harvested it in between, you will see 'empty' even though
it already respawned, and the lower bound is inflated. Hence two methods:
  - "interval": medians of both bounds (simple, but sensitive to that bias).
  - "robust":   assumes a nearly fixed time per tier and looks for the value R that contradicts
                the fewest cycles (upper bounds below R + lower bounds above R). A contaminated
                'empty' counts as a single contradiction instead of dragging the median.
  - "game" (default): does not estimate the time: it uses the one in the game files, which for T6 and
                above is a lottery every 15 minutes and takes hours. From your data it only learns how
                much the other players leave. The other two are kept to check it against what you see.
validate.py compares them on real data and tells you which one works better.
"""
import datetime as dt
import functools
import json
import math
import pathlib
import statistics as st
from collections import Counter, defaultdict
from bisect import bisect_left, bisect_right
from itertools import groupby

CATALOG_DIR = pathlib.Path(__file__).resolve().parents[1] / "web"  # see scripts/build_maps.py

# Weight of a node by enchantment. A .0 is worth little, each level doubles.
# There is no .4: it is not a respawning node but a timed event (locked, with a countdown, at random).
ENC_WEIGHT = {0: 0.25, 1: 1.0, 2: 2.0, 3: 4.0}

# How many harvested nodes the game's own enchantment table counts for. It is the starting point;
# with many more harvests than this, your data decide.
ENC_PRIOR_STRENGTH = 30
MIN_ENCHANTED_TIER = 4  # T1 to T3 are never enchanted

DEFAULT_METHOD = "game"  # respawn times of the game files; "robust" and "interval" only use what you logged
MIN_CYCLES = 3          # minimum cycles to trust a (resource, tier) group
TOLERANCE = 0.10        # ±10% window around the robust estimate
P_MAX = 0.90            # even after respawning, another player may have beaten you to it
P_MIN = 0.02
P_NO_DATA = 0.50
MAX_INFORMATIVE_CYCLE = 120  # minutes; see _summarize

# Creatures with a spawn spot: stored as "nodes" (the spot where they appear), where
# 'harvested' = you killed it. They share all the respawn logic but are never mixed with
# gathering nodes when estimating (different family).
CREATURES = ("mammoth",)

# How the game refills an empty node (harvestables.xml, checked 2026-12-26): every so many minutes, give or
# take half, it has a chance of getting a charge back. {tier: (minutes between tries, chance)}
REGROWTH = {1: (2, 1), 2: (1, 1), 3: (2, 1), 4: (4, 1), 5: (12, 1), 6: (15, 0.2554), 7: (15, 0.0669), 8: (15, 0.0537)}
SURE_REGROWTH = ("hide",)     # they are animals: a new one always comes at the first try (mobs.xml)
COLORS = ("blue", "yellow", "red", "black", "avalon", "?")
P_MAX_PRIOR = (0.6, 5)        # what the others leave before having data, and how many visits it is worth
# Prior window (minutes) until there is data of your own. Mammoth: 450-1350 s according to
# albiondatabase.com (taken from the game's database, to be checked in the field).
PRIOR_WINDOW = {"mammoth": (7.5, 22.5)}
# Robust window width by resource: mammoth respawn is variable, not fixed.
RESOURCE_TOLERANCE = {"mammoth": 0.5}
# Kinds of mammoth: tier and calf chance per kill, from the game's mobs.xml (base value: the map multiplies
# it, see "loot" in web/maps.json, and so does Premium). In the game: Mammoth, Ancient Mammoth, Old White's Aspect, Old White.
MAMMOTHS = {"common": (8, 0.000161), "ancient": (8, 0.002885), "aspect": (6, 0.0), "guardian": (6, 0.364)}


def family(resource):
    return "creature" if resource in CREATURES else "node"


# ---------------------------------------------------------------- time
def iso(t):
    return t.astimezone(dt.timezone.utc).isoformat(timespec="seconds")


def parse_ts(s):
    return dt.datetime.fromisoformat(s)


def utc_now():
    return dt.datetime.now(dt.timezone.utc)


def minutes(a, b):
    return (b - a).total_seconds() / 60


def quantile(values, q):
    v = sorted(values)
    return v[int(round(q * (len(v) - 1)))]


# ---------------------------------------------------------------- data
def load_observations(con, until=None):
    """Observations sorted by node and time. 'until' (datetime) leaves out anything later.
    Rare mammoths and .4 resources are left out: they turn up at random, so there is no respawn
    to learn, and a single .4 would inflate every map that shares its enchantment odds."""
    rows = con.execute(
        """SELECT o.node_id, n.zone, n.label, n.resource, n.tier, z.color,
                  o.ts, o.state, o.enchantment
           FROM observations o
           JOIN nodes n ON n.id = o.node_id
           LEFT JOIN zones z ON z.name = n.zone
           WHERE COALESCE(n.kind, 'common') = 'common' AND COALESCE(o.enchantment, 0) < 4
           ORDER BY o.node_id, o.ts"""
    ).fetchall()
    if until is not None:
        rows = [r for r in rows if parse_ts(r["ts"]) < until]
    return rows


# ---------------------------------------------------------------- respawn
def respawn_intervals(rows):
    """One dict per complete cycle: lower (lo) and upper (hi) bound in minutes."""
    res = []
    for _, obs in groupby(rows, key=lambda r: r["node_id"]):
        t0, lo = None, 0.0
        for r in obs:
            ts = parse_ts(r["ts"])
            if t0 is not None:
                m = minutes(t0, ts)
                if r["state"] == "empty":
                    lo = max(lo, m)
                    continue
                res.append(dict(resource=r["resource"], tier=r["tier"], color=r["color"],
                                family=family(r["resource"]),
                                lo=lo, hi=m, enc=r["enchantment"] or 0))
                t0 = None
            if r["state"] == "harvested":
                t0, lo = ts, 0.0
    return res


def _summarize(ivs):
    los, his = [i["lo"] for i in ivs], [i["hi"] for i in ivs]
    # A 5-hour cycle (you harvested and came back the next day) says almost nothing: its upper
    # bound is huge. The robust method uses only "short" cycles if there are enough of them;
    # otherwise, all of them.
    short = [i for i in ivs if i["hi"] <= MAX_INFORMATIVE_CYCLE]
    base = short if len(short) >= MIN_CYCLES else ivs
    return dict(n=len(ivs), n_short=len(short), lo=st.median(los), hi=st.median(his),
                mid=st.median((i["lo"] + i["hi"]) / 2 for i in ivs),
                min_hi=min(his), max_lo=max(los), robust=consistency(base))


def consistency(ivs):
    """R that minimizes #(hi < R) + #(lo > R). Ties go to the largest (closest to the upper
    bounds, which are the ones the competition bias does not contaminate)."""
    cands = sorted({i["lo"] for i in ivs} | {i["hi"] for i in ivs})
    his = sorted(i["hi"] for i in ivs)
    los = sorted(i["lo"] for i in ivs)
    best, best_r = None, None
    for r in cands:
        cost = bisect_left(his, r) + (len(los) - bisect_right(los, r))
        if best is None or cost <= best:
            best, best_r = cost, r
    return best_r


def summarize_respawn(intervals):
    """Summary at three levels: (resource, tier), (family, tier) and global per family.
    "t" also accepts the bare tier as a key (= family 'node')."""
    by_rt, by_t, by_f = defaultdict(list), defaultdict(list), defaultdict(list)
    for i in intervals:
        f = i.get("family") or family(i["resource"])
        by_rt[(i["resource"], i["tier"])].append(i)
        by_t[(f, i["tier"])].append(i)
        by_f[f].append(i)
    t = {k: _summarize(v) for k, v in by_t.items()}
    t.update({tier: v for (f, tier), v in t.items() if f == "node"})
    return {
        "rt": {k: _summarize(v) for k, v in by_rt.items()},
        "t": t,
        "*": {f: _summarize(v) for f, v in by_f.items()},
    }


def game_window(resource, tier):
    """(lo, hi, minutes between tries, chance): from the first moment it can be back until it is 90% sure."""
    step, chance = REGROWTH[tier]
    if chance >= 1 or resource in SURE_REGROWTH:
        return 0.5 * step, 1.5 * step, step, 1
    return 0.5 * step, step * (0.5 + math.log(0.1) / math.log(1 - chance)), step, chance


def regrown(window, elapsed):
    """Chance that the game has already refilled it, whatever the other players do."""
    lo, hi, *curve = window
    if curve and curve[1] < 1:
        step, chance = curve
        return 1 - (1 - chance) ** max(0.0, elapsed / step - 0.5)
    return max(0.0, min(1.0, (elapsed - lo) / (hi - lo)))


def estimate(summary, resource, tier, method=DEFAULT_METHOD):
    """Window (lo, hi, ...) in minutes in which the respawn is expected, and where it came from."""
    if method == "game" and tier in REGROWTH and family(resource) == "node":
        return game_window(resource, tier), "game"
    field = "n" if method == "interval" else "n_short"
    f = family(resource)
    for level, key, source in (("rt", (resource, tier), "own"), ("t", (f, tier), "tier")):
        r = summary[level].get(key)
        if r and r[field] >= MIN_CYCLES:
            break
    else:
        if resource in PRIOR_WINDOW:
            return PRIOR_WINDOW[resource], "prior"
        r, source = summary["*"].get(f), "global"
    if r is None:
        return None, "no data"
    if method == "interval":
        return (r["lo"], r["hi"]), source
    c = r["robust"]
    tol = RESOURCE_TOLERANCE.get(resource, TOLERANCE)
    return (c * (1 - tol), c * (1 + tol)), source


# ---------------------------------------------------------------- state and probability
def current_state(node_obs):
    """From the (sorted) observations of ONE node, return:
       ("full", t)              if it was last seen full
       ("empty", t0, exact)     t0 = empty since when; exact=False if you found it
                                already empty (it has been so for at least that long)
       None                     no observations
    """
    if not node_obs:
        return None
    last = node_obs[-1]
    if last["state"] == "full":
        return ("full", parse_ts(last["ts"]))
    t0, exact = None, True
    for r in reversed(node_obs):
        if r["state"] == "harvested":
            return ("empty", parse_ts(r["ts"]), True)
        if r["state"] == "full":
            break
        t0, exact = parse_ts(r["ts"]), False
    return ("empty", t0, exact)


def prob_full(state, window, now, p_max=P_MAX):
    """Probability that the node is full at 'now'.
    p_max = probability of finding it full once the respawn window has passed (below 1
    because other players harvest too); better learned from data with p_max_by_color."""
    if state is None:
        return min(P_NO_DATA, p_max)
    if state[0] == "full":
        # seen full: decays over time because someone else may harvest it
        return max(min(P_NO_DATA, p_max), P_MAX - minutes(state[1], now) / 240)
    if window is None:
        return min(P_NO_DATA, p_max)
    elapsed = minutes(state[1], now)
    return P_MIN + (p_max - P_MIN) * regrown(window, elapsed)


def p_max_by_color(rows, summary, method=DEFAULT_METHOD, minimum=20):
    """Learn, per zone color, how often you found a node full once its respawn window had
    already passed. It reflects competition from other players in each kind of zone.
    With the game's times, which can take hours, every return counts for the chance of being refilled.
    Returns {(family, color): p}; without data, P_MAX. Read it through pmax_for()."""
    counts = defaultdict(lambda: [0, 0])
    share, weight = P_MAX_PRIOR
    likely = {("node", c): [share * weight, weight] for c in COLORS} if method == "game" else {}
    for obs in by_node(rows).values():
        for i in range(1, len(obs)):
            state = current_state(obs[:i])
            if state is None or state[0] != "empty":
                continue
            o = obs[i]
            window, source = estimate(summary, o["resource"], o["tier"], method)
            if source == "game":
                c = likely[(family(o["resource"]), o["color"] or "?")]
                c[0] += o["state"] != "empty"
                c[1] += regrown(window, minutes(state[1], parse_ts(o["ts"])))
                continue
            if window is None or minutes(state[1], parse_ts(o["ts"])) < window[1]:
                continue
            c = counts[(family(o["resource"]), o["color"] or "?")]
            c[0] += o["state"] != "empty"
            c[1] += 1
    fitted = likely | {k: c for k, c in counts.items() if c[1] >= minimum}
    return defaultdict(lambda: P_MAX, {k: max(P_MIN, min(P_MAX, a / n)) for k, (a, n) in fitted.items()})


def pmax_for(pmax, resource, color):
    return pmax[(family(resource), color or "?")]


def calf_rate(kills, calves, z=1.96):
    """Calf probability per kill with a Wilson interval (95%).
    With 0 calves, the upper bound is the "rule of 3": p < 3/n."""
    if kills == 0:
        return None
    p = calves / kills
    den = 1 + z * z / kills
    center = (p + z * z / (2 * kills)) / den
    margin = z * ((p * (1 - p) / kills + z * z / (4 * kills * kills)) ** 0.5) / den
    lo, hi = max(0.0, center - margin), min(1.0, center + margin)
    if calves == 0:
        hi = min(hi, 3 / kills)
    return p, lo, hi


def kills_needed(p, prob=0.5):
    """How many kills it takes to have a 'prob' chance of at least one calf."""
    import math
    if not p or p <= 0:
        return None
    if p >= 1:
        return 1
    return math.ceil(math.log(1 - prob) / math.log(1 - p))


def expected_enc_by_color(rows):
    """Expected weight (ENC_WEIGHT) of a full node, by zone color."""
    by_color = defaultdict(list)
    for r in rows:
        if r["state"] != "empty" and family(r["resource"]) == "node":
            by_color[r["color"] or "?"].append(ENC_WEIGHT[r["enchantment"] or 0])
    global_ = [w for ws in by_color.values() for w in ws]
    default = st.mean(global_) if global_ else 0.5
    return {c: st.mean(ws) for c, ws in by_color.items()}, default


@functools.lru_cache(maxsize=1)
def load_catalog():
    """Enchantment odds of the game's maps: {"maps": {zone: distribution}, "enchant": {distribution: {tier: [P]}}}."""
    try:
        maps = json.loads((CATALOG_DIR / "maps.json").read_text(encoding="utf-8"))
        enchant = json.loads((CATALOG_DIR / "enchant.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"maps": {}, "enchant": {}}
    return {"maps": {x["name"]: x["enchant"] for x in maps}, "enchant": enchant}


def enc_prior(catalog, zone, tier):
    """(group, expected weight) according to the game's table, or None if the map is not in the catalog.
    Maps and tiers with the same odds share the group, so their data add up."""
    table = catalog["enchant"].get(catalog["maps"].get(zone))
    if table is None:
        return None
    if tier < MIN_ENCHANTED_TIER:
        return ("plain", "*"), ENC_WEIGHT[0]
    key = str(tier) if str(tier) in table else "*"
    return (catalog["maps"][zone], key), sum(p * ENC_WEIGHT[k] for k, p in enumerate(table[key]))


def enc_by_prior(rows, catalog):
    """Harvests per group of enc_prior: {group: [sum of weights, count]}."""
    out = defaultdict(lambda: [0.0, 0])
    for r in rows:
        if r["state"] == "harvested" and r["enchantment"] is not None and family(r["resource"]) == "node":
            prior = enc_prior(catalog, r["zone"], r["tier"])
            if prior:
                out[prior[0]][0] += ENC_WEIGHT[r["enchantment"]]
                out[prior[0]][1] += 1
    return out


def enc_weight(catalog, harvests, zone, tier):
    """Expected weight of a full node: the game's table corrected with your harvests. None if unknown map."""
    prior = enc_prior(catalog, zone, tier)
    if prior is None:
        return None
    total, n = harvests.get(prior[0], (0.0, 0))
    return (ENC_PRIOR_STRENGTH * prior[1] + total) / (ENC_PRIOR_STRENGTH + n)


def enc_distribution(intervals):
    by_color = defaultdict(Counter)
    for i in intervals:
        by_color[i["color"] or "?"][i["enc"]] += 1
    return by_color


def by_node(rows):
    return {k: list(g) for k, g in groupby(rows, key=lambda r: r["node_id"])}
