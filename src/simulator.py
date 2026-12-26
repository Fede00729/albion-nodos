"""Simulated world with a "known truth" to test the tool before (and besides) playing.

In the simulator we DO know the real respawn time and how enchantment is rolled, so we can
measure whether the estimators get it right and whether the planned route beats wandering at
random. The world's values are MADE UP: they test the software and say nothing about the game.

  python src/simulator.py populate --days 7 --db sim.db   # generate data as if you had played
  python src/simulator.py compare --seed 1                # experiment: planned route vs random
  python src/simulator.py hunt --seed 1                   # experiment: mammoth circuit vs free
"""
import argparse
import datetime as dt
import os
import random
import statistics as st

import model as m
import routes
from experiment import bootstrap_difference
from db import recreate

UTC = dt.timezone.utc
START = dt.datetime(2026, 1, 5, tzinfo=UTC)

# ---- parameters of the fictional world
# Two worlds. "game": nodes come back the way the game files say (model.REGROWTH). "fixed": every tier takes
# a made-up fixed time; it only serves to check that the robust and interval methods find a known value.
TIER_RESPAWN = {4: 20, 5: 25, 6: 30, 7: 35, 8: 40}    # minutes, in the fixed world
JITTER = 0.10                                         # ±10% per respawn
ENC_PROBS = {                                         # P(.0) .. P(.3) by color
    "yellow": [0.60, 0.30, 0.08, 0.02],
    "red":     [0.50, 0.30, 0.12, 0.08],
    "black":    [0.30, 0.30, 0.20, 0.20],
}
TIER_COLOR = {"yellow": 5, "red": 6, "black": 7}
RIVAL_MINUTES = {"yellow": 25, "red": 50, "black": 90}  # average minutes until someone else harvests it
LOOK_MINUTES, HARVEST_MINUTES = 0.3, 1.5
RESOURCES = ("wood", "stone", "ore", "fiber")
# ---- mammoths (also made up, except the respawn: 450-1350 s according to albiondatabase.com)
MAMMOTH_RESPAWN = (7.5, 22.5)  # minutes, uniform
MAMMOTH_RIVAL_MINUTES = 60     # average minutes until another player kills it
MAMMOTH_ZONES, MAMMOTH_SPOTS = 5, (1, 3)
KILL_MINUTES = 3.0
P_CALF = 0.01                  # MADE UP: the real rate is estimated from your data


class Node:
    __slots__ = ("id", "zone", "resource", "tier", "color", "ready_at", "enc")

    @property
    def is_mammoth(self):
        return self.resource == "mammoth"


class World:
    def __init__(self, seed=0, zones_per_color=4, nodes_per_zone=(6, 10), regrowth="game"):
        self.regrowth = regrowth
        self.rng = random.Random(seed)
        r = self.rng
        self.zones = []           # (name, tier, color)
        for color in ("yellow", "red", "black"):
            for i in range(zones_per_color):
                self.zones.append((f"{color}-{i + 1}", TIER_COLOR[color], color))
        n = len(self.zones)
        self.edges = {}           # ring + a few shortcuts
        for i in range(n):
            self._add_edge(self.zones[i][0], self.zones[(i + 1) % n][0], r.uniform(2, 5))
        for _ in range(n // 3):
            a, b = r.sample(range(n), 2)
            self._add_edge(self.zones[a][0], self.zones[b][0], r.uniform(3, 6))
        self.neighbors = {}
        for (a, b) in self.edges:
            self.neighbors.setdefault(a, []).append(b)
        self.nodes, self.by_zone = [], {}
        for name, tier, color in self.zones:
            for k in range(r.randint(*nodes_per_zone)):
                nd = Node()
                nd.zone, nd.tier, nd.color = name, tier, color
                nd.resource = r.choice(RESOURCES)
                nd.ready_at = START - dt.timedelta(minutes=r.uniform(0, 60))
                nd.enc = self.draw_enc(color)
                nd.id = None
                self.nodes.append(nd)
                self.by_zone.setdefault(name, []).append(nd)
        # mammoths use a separate generator so the rest of the world does not change
        rm = random.Random(seed + 1000)
        self.calves = 0
        for name, _, color in rm.sample(self.zones, MAMMOTH_ZONES):
            for _ in range(rm.randint(*MAMMOTH_SPOTS)):
                nd = Node()
                nd.zone, nd.tier, nd.color, nd.resource, nd.enc, nd.id = name, 8, color, "mammoth", 0, None
                nd.ready_at = START - dt.timedelta(minutes=rm.uniform(0, 30))
                self.nodes.append(nd)
                self.by_zone.setdefault(name, []).append(nd)

    def _add_edge(self, a, b, w):
        self.edges[(a, b)] = self.edges[(b, a)] = w

    def draw_enc(self, color):
        return self.rng.choices(range(4), ENC_PROBS[color])[0]

    def respawn(self, node):
        if node.is_mammoth:
            return self.rng.uniform(*MAMMOTH_RESPAWN)
        if self.regrowth == "game":
            step, chance = m.REGROWTH[node.tier]
            total = step * self.rng.uniform(0.5, 1.5)
            while self.rng.random() >= chance:
                total += step * self.rng.uniform(0.5, 1.5)
            return total
        return TIER_RESPAWN[node.tier] * self.rng.uniform(1 - JITTER, 1 + JITTER)

    # ---- database
    def build(self, con):
        con.executemany("INSERT INTO zones VALUES (?, ?, ?)", self.zones)
        con.executemany("INSERT INTO connections VALUES (?, ?, ?)",
                        [(a, b, w) for (a, b), w in self.edges.items()])
        for i, nd in enumerate(self.nodes):
            cur = con.execute("INSERT INTO nodes (zone, label, resource, tier) VALUES (?, ?, ?, ?)",
                              (nd.zone, f"{'m' if nd.is_mammoth else 'n'}{i}", nd.resource, nd.tier))
            nd.id = cur.lastrowid
        con.commit()

    # ---- dynamics
    def advance(self, nd, t):
        """Apply other players' harvests up to instant t. Return whether it is full."""
        while nd.ready_at <= t:
            avg = MAMMOTH_RIVAL_MINUTES if nd.is_mammoth else RIVAL_MINUTES[nd.color]
            other = nd.ready_at + dt.timedelta(minutes=self.rng.expovariate(1 / avg))
            if other > t:
                break
            nd.ready_at = other + dt.timedelta(minutes=self.respawn(nd))
            if not nd.is_mammoth:
                nd.enc = self.draw_enc(nd.color)
        return nd.ready_at <= t

    def visit(self, zone, t, end, obs, log_prob, hunt=False):
        """Walk through the zone from t (datetime) without going past end. Return (t, gain).
        Gain: enchantment points (gathering) or mammoths killed (hunt)."""
        gain = 0.0
        nodes = [nd for nd in self.by_zone[zone] if nd.is_mammoth == hunt]
        self.rng.shuffle(nodes)
        for nd in nodes:
            if t >= end:
                break
            t += dt.timedelta(minutes=LOOK_MINUTES)
            calf = None
            if self.advance(nd, t):
                enc = nd.enc
                if nd.is_mammoth:
                    gain += 1
                    t += dt.timedelta(minutes=KILL_MINUTES)
                    calf = int(self.rng.random() < P_CALF)
                    self.calves += calf
                else:
                    gain += m.ENC_WEIGHT[enc]
                    t += dt.timedelta(minutes=HARVEST_MINUTES)
                    nd.enc = self.draw_enc(nd.color)
                state = ("harvested", enc)
                nd.ready_at = t + dt.timedelta(minutes=self.respawn(nd))
            else:
                state = ("empty", None)
            if self.rng.random() < log_prob:
                obs.append((nd.id, m.iso(t), state[0], state[1], calf))
        return t, gain

    def session(self, con, strategy, start, t0, duration, log_prob=0.95, k=6, network=None,
                max_lap=30):
        """Play a session and log it in the database. Return the gain (enchantment points)."""
        end = t0 + dt.timedelta(minutes=duration)
        t, current, total, obs = t0, start, 0.0, []

        def move(dest):
            nonlocal t, current
            route = routes.shortest_path(network[1], current, dest) if network else [current, dest]
            for a, b in zip(route, route[1:]):
                t += dt.timedelta(minutes=self.edges[(a, b)])
            current = dest

        if strategy == "random":
            while t < end:
                t, g = self.visit(current, t, end, obs, log_prob)
                total += g
                move(self.rng.choice(self.neighbors[current]))
        elif strategy == "hunt_free":
            # a hunter who KNOWS where the mammoths are but goes from place to place without optimizing
            with_mammoth = [z for z, ns in self.by_zone.items() if any(nd.is_mammoth for nd in ns)]
            while t < end:
                t, g = self.visit(current, t, end, obs, log_prob, hunt=True)
                total += g
                move(self.rng.choice([z for z in with_mammoth if z != current]))
        elif strategy == "hunt_route":
            con.executemany("INSERT INTO observations (node_id, ts, state, enchantment, calf) "
                            "VALUES (?, ?, ?, ?, ?)", obs)
            obs = []
            c = routes.circuit(con, start, max_lap=max_lap, now=t, network=network)
            lap = c["zones"] or [self.rng.choice(self.neighbors[start])]
            while t < end:
                for z in lap + [start]:
                    if t >= end:
                        break
                    if z != current:
                        move(z)
                    t, g = self.visit(z, t, end, obs, log_prob, hunt=True)
                    total += g
        elif strategy == "watch":
            # measurement protocol: back and forth between the starting zone and a neighbor,
            # checking the same nodes every few minutes
            pair = (start, self.rng.choice(self.neighbors[start]))
            i = 0
            while t < end:
                t, g = self.visit(current, t, end, obs, log_prob)
                total += g
                i += 1
                move(pair[i % 2])
        else:
            replans = 0
            while t < end and replans < 4:
                con.executemany("INSERT INTO observations (node_id, ts, state, enchantment, calf) "
                                "VALUES (?, ?, ?, ?, ?)", obs)
                obs = []
                remaining = m.minutes(t, end)
                plan = routes.plan_route(con, current, remaining, now=t, k=k, network=network)
                replans += 1
                if not plan["stops"]:
                    break
                for z, *_ in plan["stops"]:
                    if z != current:
                        move(z)
                    if t >= end:
                        break
                    t, g = self.visit(z, t, end, obs, log_prob)
                    total += g
        con.executemany("INSERT INTO observations (node_id, ts, state, enchantment, calf) "
                        "VALUES (?, ?, ?, ?, ?)", obs)
        con.commit()
        return total


def new_db(path):
    return recreate(path)


def populate(con, world, days, sessions_per_day=2, duration=60, strategy="random", since=START):
    """Sessions at random hours. Return [(ts, strategy, gain/hour)]."""
    network = routes.graph(con)
    out = []
    for d in range(days):
        hours = sorted(world.rng.uniform(0, 22) for _ in range(sessions_per_day))
        for h in hours:
            t0 = since + dt.timedelta(days=d, hours=h)
            if strategy == "measurement":   # week 1 of the plan: half watch, half exploration
                strat = world.rng.choice(("random", "watch"))
            elif strategy == "alternate":
                strat = world.rng.choice(("random", "route"))
            else:
                strat = strategy
            start = world.rng.choice(world.zones)[0] if strat == "watch" else world.zones[0][0]
            g = world.session(con, strat, start, t0, duration, network=network)
            out.append((t0, strat, g * 60 / duration))
    return out


def compare(seed=1, warmup_days=5, trial_days=10, sessions_per_day=3, duration=60,
            db="sim_compare.db", verbose=True, regrowth="game"):
    """A/B experiment: first collect data at random, then alternate strategies."""
    world = World(seed, regrowth=regrowth)
    con = new_db(db)
    world.build(con)
    populate(con, world, warmup_days, sessions_per_day, duration, "measurement")
    since = START + dt.timedelta(days=warmup_days)
    network = routes.graph(con)
    res = {"random": [], "route": []}
    for d in range(trial_days):
        hours = sorted(world.rng.uniform(0, 22) for _ in range(sessions_per_day * 2))
        order = ["random", "route"] * sessions_per_day
        world.rng.shuffle(order)  # randomized, same number of each per day
        for h, strat in zip(hours, order):
            t0 = since + dt.timedelta(days=d, hours=h)
            g = world.session(con, strat, world.zones[0][0], t0, duration, network=network)
            res[strat].append(g * 60 / duration)
    diff, lo, hi = bootstrap_difference(res["route"], res["random"], seed=seed)
    out = dict(random=st.mean(res["random"]), route=st.mean(res["route"]), diff=diff, ic=(lo, hi),
               n=len(res["route"]), con=con, world=world, raw=res)
    if verbose:
        print(f"\n== Experiment: planned route vs random (seed {seed}) ==")
        print(f"Sessions per strategy: {out['n']}  ({duration} min each)")
        print(f"Random: {out['random']:.1f} points/hour")
        print(f"Route : {out['route']:.1f} points/hour  ({out['route'] / out['random'] - 1:+.0%})")
        print(f"Difference: {diff:+.1f}  bootstrap 95% CI [{lo:+.1f}, {hi:+.1f}]  -> "
              + ("the route WINS" if lo > 0 else "inconclusive"))
        if regrowth == "fixed":
            truth_vs_estimate(con)
    return out


def compare_hunt(seed=1, warmup_days=2, trial_days=10, sessions_per_day=3, duration=60,
                 max_lap=90, db="sim_hunt.db", verbose=True):
    """Hunting A/B experiment: optimized circuit vs going from one known spot to another."""
    world = World(seed)
    con = new_db(db)
    world.build(con)
    network = routes.graph(con)
    # first zone with mammoths, in the world's order
    start = next(z for z, *_ in world.zones if any(nd.is_mammoth for nd in world.by_zone[z]))
    for d in range(warmup_days):
        for h in sorted(world.rng.uniform(0, 22) for _ in range(sessions_per_day)):
            world.session(con, "hunt_free", start, START + dt.timedelta(days=d, hours=h), duration, network=network)
    since = START + dt.timedelta(days=warmup_days)
    res = {"hunt_free": [], "hunt_route": []}
    calves0 = world.calves
    for d in range(trial_days):
        hours = sorted(world.rng.uniform(0, 22) for _ in range(sessions_per_day * 2))
        order = ["hunt_free", "hunt_route"] * sessions_per_day
        world.rng.shuffle(order)
        for h, strat in zip(hours, order):
            g = world.session(con, strat, start, since + dt.timedelta(days=d, hours=h), duration,
                              network=network, max_lap=max_lap)
            res[strat].append(g * 60 / duration)
    a, b = res["hunt_route"], res["hunt_free"]
    diff, lo, hi = bootstrap_difference(a, b, seed=seed)
    out = dict(free=st.mean(b), route=st.mean(a), diff=diff, ic=(lo, hi), n=len(a), con=con,
               world=world, raw=res, calves=world.calves - calves0)
    if verbose:
        print(f"\n== Hunt experiment: circuit vs free (seed {seed}) ==")
        print(f"Sessions per strategy: {out['n']}  ({duration} min each), starting from {start}")
        print(f"Free   : {out['free']:.1f} mammoths/hour")
        print(f"Circuit: {out['route']:.1f} mammoths/hour  ({out['route'] / out['free'] - 1:+.0%})")
        print(f"Difference: {diff:+.1f}  95% CI [{lo:+.1f}, {hi:+.1f}]  -> "
              + ("the circuit WINS" if lo > 0 else "the circuit LOSES" if hi < 0 else "inconclusive"))
        print(f"With P(calf) = {P_CALF:.0%} (made up): average hours per calf -> "
              f"free {1 / (P_CALF * out['free']):.1f} h, circuit {1 / (P_CALF * out['route']):.1f} h")
        ivs = [i for i in m.respawn_intervals(m.load_observations(con)) if i["resource"] == "mammoth"]
        r = m.summarize_respawn(ivs)
        window = m.estimate(r, "mammoth", 8)[0]
        print(f"Estimated mammoth respawn: {window[0]:.1f}-{window[1]:.1f} min (truth: "
              f"{MAMMOTH_RESPAWN[0]}-{MAMMOTH_RESPAWN[1]})")
    return out


def truth_vs_estimate(con):
    ivs = m.respawn_intervals(m.load_observations(con))
    res = m.summarize_respawn(ivs)
    print("\n-- Respawn: truth vs estimate (minutes) --")
    print(f"{'tier':>4}{'truth':>8}{'robust':>9}{'interval':>11}")
    for tier, r in sorted((k, v) for k, v in res["t"].items() if isinstance(k, int)):
        rob = m.estimate(res, None, tier, "robust")[0]
        itv = m.estimate(res, None, tier, "interval")[0]
        print(f"{tier:>4}{TIER_RESPAWN[tier]:>8}{sum(rob) / 2:>9.1f}{sum(itv) / 2:>11.1f}")


def main():
    p = argparse.ArgumentParser(description="Node simulator")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("populate", help="generate practice data in a separate database")
    a.add_argument("--days", type=int, default=7)
    a.add_argument("--sessions", type=int, default=3)
    a.add_argument("--db", default="sim.db")
    a.add_argument("--seed", type=int, default=0)
    hu = sub.add_parser("hunt", help="experiment: mammoth circuit vs going spot to spot")
    hu.add_argument("--seed", type=int, default=1)
    hu.add_argument("--lap", type=float, default=90, help="maximum minutes per lap")
    hu.add_argument("--db", default="sim_hunt.db")
    c = sub.add_parser("compare", help="experiment: planned route vs random")
    c.add_argument("--seed", type=int, default=1)
    c.add_argument("--warmup", type=int, default=5)
    c.add_argument("--trial", type=int, default=10)
    c.add_argument("--regrowth", choices=("game", "fixed"), default="game", help="how nodes come back")
    c.add_argument("--db", default="sim_compare.db")
    x = p.parse_args()
    if x.cmd == "populate":
        world = World(x.seed)
        con = new_db(x.db)
        world.build(con)
        populate(con, world, x.days, x.sessions, strategy="measurement")
        print(f"Done: {x.db}. Try it with:  ALBION_DB={x.db} python src/analysis.py")
        print("(Note: simulated dates start in January 2026, so 'ready' will show everything "
              "as respawned.)")
    elif x.cmd == "hunt":
        compare_hunt(x.seed, max_lap=x.lap, db=x.db)
    else:
        compare(x.seed, x.warmup, x.trial, db=x.db, regrowth=x.regrowth)


if __name__ == "__main__":
    main()
