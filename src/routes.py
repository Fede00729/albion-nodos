"""Route planner: which zones to visit, in which order, in a given time.

  python src/routes.py "Bridgewatch Hinterlands" 60                # 60 minutes from that zone
  python src/routes.py "Bridgewatch Hinterlands" 90 --round-trip   # and back to the starting point
  python src/routes.py "<zone>" 40 --mode hunt                     # mammoth circuit to repeat

How it decides:
  1. For each known node, compute P(full) at the moment you would arrive
     (nodes keep respawning while you travel).
  2. Node value = P(full) × expected enchantment weight: the game's odds for that map and tier,
     corrected with your harvests (for a map outside the catalog, the average of its color).
     Zone value = sum of its nodes. Zones without data get an "exploration" value (the average
     of the known zones of that color), so you gradually discover them too.
  3. Time in a zone = ZONE_BASE_MINUTES + MINUTES_PER_NODE × expected full nodes.
  4. Among the K most promising zones, find the order that maximizes total value within the
     time budget (exhaustive search: with K=7 that is ~13,700 orders, instantaneous).
It needs the map connections, logged with `record.py connection`.

Hunt mode (mammoths): instead of a one-way route, it looks for a CIRCUIT that starts and ends in
your zone and is worth repeating over and over. If the lap is too short, spots are still empty;
if it is too long, you waste time traveling and others beat you to them. The chosen circuit
maximizes mammoths killed per hour in steady state (lap after lap), which in turn tells how many
hours a calf takes on average.
"""
import argparse
import datetime as dt
import statistics as st
from collections import defaultdict

import model as m
from db import connect

ZONE_BASE_MINUTES = 3.0       # minutes to walk through a zone even if you harvest nothing
MINUTES_PER_NODE = 1.5        # minutes per harvested node (approach + harvest)
HUNT_ZONE_BASE_MINUTES = 1.5  # minutes to check the mammoth spots of a zone
MINUTES_PER_KILL = 3.0        # minutes per mammoth killed (fight + skinning); measure and adjust
DEFAULT_EXPLORATION_VALUE = 1.0
TIE = 1e-9                    # smaller differences between circuits are rounding noise
INF = float("inf")


# ---------------------------------------------------------------- graph
def graph(con):
    """Shortest distances between zones (Floyd-Warshall) and the table to rebuild paths."""
    zones = [r["name"] for r in con.execute("SELECT name FROM zones")]
    dist = {a: {b: (0.0 if a == b else INF) for b in zones} for a in zones}
    next_hop = {a: {b: (b if a == b else None) for b in zones} for a in zones}
    for r in con.execute("SELECT zone_a, zone_b, minutes FROM connections"):
        a, b, w = r["zone_a"], r["zone_b"], r["minutes"]
        if w < dist[a][b]:
            dist[a][b], next_hop[a][b] = w, b
    for k in zones:
        for i in zones:
            dik = dist[i][k]
            if dik == INF:
                continue
            for j in zones:
                if dik + dist[k][j] < dist[i][j]:
                    dist[i][j] = dik + dist[k][j]
                    next_hop[i][j] = next_hop[i][k]
    return dist, next_hop


def shortest_path(next_hop, a, b):
    if next_hop[a][b] is None:
        return []
    out = [a]
    while a != b:
        a = next_hop[a][b]
        out.append(a)
    return out


# ---------------------------------------------------------------- value
class Context:
    """Everything needed to value zones at a given instant."""

    def __init__(self, con, now, method=m.DEFAULT_METHOD, mode="gathering", catalog=None):
        self.now, self.mode = now, mode
        wanted = "creature" if mode == "hunt" else "node"
        rows = m.load_observations(con, until=now)
        self.summary = m.summarize_respawn(m.respawn_intervals(rows))
        self.w_color, self.w_default = m.expected_enc_by_color(rows)
        catalog = catalog or m.load_catalog()
        harvests = m.enc_by_prior(rows, catalog)
        self.pmax = m.p_max_by_color(rows, self.summary, method)
        self.color = {r["name"]: r["color"] for r in con.execute("SELECT name, color FROM zones")}
        obs = m.by_node(rows)
        self.nodes = defaultdict(list)  # zone -> [(label, state, window, w, p_max)]
        for n in con.execute("SELECT id, zone, label, resource, tier FROM nodes "
                             "WHERE COALESCE(kind, 'common') = 'common'"):  # rare mammoths have no schedule
            if m.family(n["resource"]) != wanted:
                continue
            window, _ = m.estimate(self.summary, n["resource"], n["tier"], method)
            color = self.color.get(n["zone"]) or "?"
            known = m.enc_weight(catalog, harvests, n["zone"], n["tier"])
            w = 1.0 if mode == "hunt" else known if known is not None else self.w_color.get(color, self.w_default)
            self.nodes[n["zone"]].append((n["label"], m.current_state(obs.get(n["id"], [])),
                                          window, w, m.pmax_for(self.pmax, n["resource"], color)))
        # exploration value by color: what a known zone of that color yields on average
        by_color = defaultdict(list)
        for zone, ns in self.nodes.items():
            by_color[self.color.get(zone)].append(sum(min(m.P_NO_DATA, pm) * w for *_, w, pm in ns))
        self.explore = {c: st.mean(v) for c, v in by_color.items()}
        self.explore_default = (st.mean(self.explore.values()) if self.explore
                                 else DEFAULT_EXPLORATION_VALUE)

    def value(self, zone, minute):
        """(expected value, minutes spent in the zone) if you arrive 'minute' minutes from now."""
        t = self.now + dt.timedelta(minutes=minute)
        ns = self.nodes.get(zone)
        if not ns:
            if self.mode == "hunt":  # without known spots it is not worth the detour
                return 0.0, HUNT_ZONE_BASE_MINUTES
            v = self.explore.get(self.color.get(zone), self.explore_default)
            return v, ZONE_BASE_MINUTES * 2
        ps = [(m.prob_full(e, window, t, pm), w) for _, e, window, w, pm in ns]
        if self.mode == "hunt":
            return sum(p * w for p, w in ps), HUNT_ZONE_BASE_MINUTES + MINUTES_PER_KILL * sum(p for p, _ in ps)
        return sum(p * w for p, w in ps), ZONE_BASE_MINUTES + MINUTES_PER_NODE * sum(p for p, _ in ps)

    def steady_state_kills(self, zone, lap):
        """Expected mammoths per pass if you return to the zone every 'lap' minutes."""
        t = self.now + dt.timedelta(minutes=lap)
        total = 0.0
        for _, _, window, _, pm in self.nodes.get(zone, []):
            total += m.prob_full(("empty", self.now, True), window, t, pm)
        return total

    def details(self, zone, minute):
        t = self.now + dt.timedelta(minutes=minute)
        return sorted(((label, m.prob_full(e, window, t, pm)) for label, e, window, _, pm in self.nodes.get(zone, [])),
                      key=lambda x: -x[1])


# ---------------------------------------------------------------- search
def plan_route(con, start, budget, now=None, round_trip=False, k=7, method=m.DEFAULT_METHOD,
               ctx=None, network=None):
    now = now or m.utc_now()
    ctx = ctx or Context(con, now, method)
    dist, next_hop = network or graph(con)
    if start not in dist:
        raise ValueError(f"Unknown zone '{start}'.")

    def reachable(z):
        there = dist[start][z]
        back = dist[z][start] if round_trip else 0
        return there + ZONE_BASE_MINUTES + back <= budget

    cands = [z for z in dist if reachable(z)]
    cands.sort(key=lambda z: ctx.value(z, dist[start][z])[0] / (dist[start][z] + ZONE_BASE_MINUTES),
               reverse=True)
    cands = cands[:k]

    best = {"value": 0.0, "min": 0.0, "stops": []}

    def dfs(current, t, value, stops, remaining):
        end = t + (dist[current][start] if round_trip else 0)
        if end <= budget and (value > best["value"] + 1e-9 or
                                   (abs(value - best["value"]) < 1e-9 and end < best["min"] - 1e-9)):
            best.update(value=value, min=end, stops=list(stops))
        for z in sorted(remaining):
            arrival = t + dist[current][z]
            if arrival >= budget:
                continue
            v, dur = ctx.value(z, arrival)
            departure = arrival + dur
            if departure + (dist[z][start] if round_trip else 0) > budget:
                continue
            stops.append((z, arrival, v, dur))
            dfs(z, departure, value + v, stops, remaining - {z})
            stops.pop()

    dfs(start, 0.0, 0.0, [], frozenset(cands))

    # full paths (zones you cross without stopping)
    legs, current = [], start
    for z, *_ in best["stops"]:
        legs.append(shortest_path(next_hop, current, z))
        current = z
    if round_trip and best["stops"]:
        legs.append(shortest_path(next_hop, current, start))
    best["legs"] = legs
    best["ctx"] = ctx
    return best


def circuit(con, start, max_lap=60, now=None, k=7, method=m.DEFAULT_METHOD, ctx=None, network=None):
    """Best hunting circuit from 'start' to repeat (at most 'max_lap' minutes per lap).
    Returns a dict with zones, minutes per lap, kills per lap and kills per hour."""
    now = now or m.utc_now()
    ctx = ctx or Context(con, now, method, mode="hunt")
    dist, next_hop = network or graph(con)
    if start not in dist:
        raise ValueError(f"Unknown zone '{start}'.")
    cands = [z for z in ctx.nodes if dist[start][z] + dist[z][start] <= max_lap]
    cands.sort(key=lambda z: len(ctx.nodes[z]) / (dist[start][z] + dist[z][start] + 1), reverse=True)
    cands = cands[:k]
    best = {"kills_per_h": 0.0, "zones": [], "lap": 0.0, "kills_per_lap": 0.0}
    best_delay = INF

    def evaluate(zones):
        travel, current = 0.0, start
        for z in zones:
            travel += dist[current][z]
            current = z
        travel += dist[current][start]
        lap = travel + HUNT_ZONE_BASE_MINUTES * len(zones)
        for _ in range(6):  # fixed point: more kills -> longer lap -> more respawned
            kills = sum(ctx.steady_state_kills(z, lap) for z in zones)
            new_lap = travel + HUNT_ZONE_BASE_MINUTES * len(zones) + MINUTES_PER_KILL * kills
            if abs(new_lap - lap) < 0.05:
                break
            lap = new_lap
        return lap, kills

    def kill_delay(zones, lap):
        """Average minute of the lap at which its mammoths are killed."""
        t, current, weighted, total = 0.0, start, 0.0, 0.0
        for z in zones:
            kills = ctx.steady_state_kills(z, lap)
            t += dist[current][z] + HUNT_ZONE_BASE_MINUTES + MINUTES_PER_KILL * kills
            weighted, total, current = weighted + t * kills, total + kills, z
        return weighted / total

    def dfs(current, travel, zones, remaining):
        nonlocal best_delay
        if zones:
            lap, kills = evaluate(zones)
            gain = kills * 60 / lap - best["kills_per_h"]
            if lap <= max_lap and kills > 0 and gain > -TIE:
                # A lap and its reverse tie: prefer the one that reaches the mammoths sooner,
                # because sessions usually end in the middle of a lap.
                delay = kill_delay(zones, lap)
                if gain > TIE or delay < best_delay - TIE:
                    best.update(kills_per_h=kills * 60 / lap, zones=list(zones), lap=lap,
                                kills_per_lap=kills)
                    best_delay = delay
        for z in sorted(remaining):
            v = travel + dist[current][z]
            if v + dist[z][start] > max_lap:
                continue
            zones.append(z)
            dfs(z, v, zones, remaining - {z})
            zones.pop()

    dfs(start, 0.0, [], frozenset(cands))
    legs, current = [], start
    for z in best["zones"]:
        legs.append(shortest_path(next_hop, current, z))
        current = z
    if best["zones"]:
        legs.append(shortest_path(next_hop, current, start))
    best["legs"], best["ctx"] = legs, ctx
    return best


def print_circuit(c, start, p_calf=None):
    ctx = c["ctx"]
    if not c["zones"]:
        print("No known mammoth spots within reach. Log them with 'record.py mammoth' "
              "as you find them.")
        return
    print(f"\n== Mammoth circuit from {start} (repeat it) ==")
    for i, (z, leg) in enumerate(zip(c["zones"], c["legs"]), 1):
        crossing = " -> ".join(leg[1:-1])
        via = f"  (via {crossing})" if crossing else ""
        now = ", ".join(f"{label} {p:.0%}" for label, p in ctx.details(z, 0))
        print(f"{i}. {z}{via}\n     spots (probability of being there NOW): {now}")
    print(f"Lap: ~{c['lap']:.0f} min, ~{c['kills_per_lap']:.1f} mammoths per lap "
          f"=> {c['kills_per_h']:.1f} mammoths/hour in steady state")
    if p_calf:
        h = m.kills_needed(p_calf, 0.5)
        print(f"At the estimated calf rate ({p_calf:.2%} per mammoth): ~{1 / p_calf / c['kills_per_h']:.1f} h "
              f"per calf on average; 50% chance after {h} mammoths "
              f"(~{h / c['kills_per_h']:.1f} h).")
    print("Adjust MINUTES_PER_KILL in routes.py to your real fight time (analysis.py mammoths measures it).")


def print_plan(plan, start, budget, round_trip):
    ctx = plan["ctx"]
    if not plan["stops"]:
        print("No stop fits in that time. Did you log the connections?")
        return
    print(f"\n== Route from {start} ({budget:g} min{', round trip' if round_trip else ''}) ==")
    for i, ((z, arrival, v, dur), leg) in enumerate(zip(plan["stops"], plan["legs"]), 1):
        crossing = " -> ".join(leg[1:-1])
        via = f"  (via {crossing})" if crossing else ""
        print(f"{i}. min {arrival:>5.1f}  {z:<28} value {v:>5.2f}  ~{dur:.0f} min in zone{via}")
        top = [f"{label} {p:.0%}" for label, p in ctx.details(z, arrival) if p >= 0.3][:6]
        if top:
            print(f"     check: {', '.join(top)}")
        elif not ctx.nodes.get(z):
            print("     zone without data: explore it and log everything you see")
    print(f"Total: expected value {plan['value']:.2f} in {plan['min']:.0f} min")
    print("value = expected weighted enchantments (.1=1, .2=2, .3=4, .4=8; .0=0.25)")


def current_calf_rate(con):
    kills, calves = con.execute(
        """SELECT COUNT(*), COALESCE(SUM(o.calf), 0) FROM observations o JOIN nodes n ON n.id = o.node_id
           WHERE n.resource = 'mammoth' AND COALESCE(n.kind, 'common') = 'common'
             AND o.state = 'harvested'""").fetchone()
    r = m.calf_rate(kills, calves)
    return r[0] if r and r[0] > 0 else None


def main():
    p = argparse.ArgumentParser(description="Gathering route planner")
    p.add_argument("start")
    p.add_argument("minutes", type=float)
    p.add_argument("--round-trip", action="store_true", help="end in the starting zone")
    p.add_argument("--k", type=int, default=7, help="candidate zones to combine (more = slower)")
    p.add_argument("--method", choices=("game", "robust", "interval"), default=m.DEFAULT_METHOD)
    p.add_argument("--mode", choices=("gathering", "hunt"), default="gathering",
                   help="hunt: mammoth circuit; 'minutes' = maximum length of a lap")
    a = p.parse_args()
    con = connect()
    if a.mode == "hunt":
        c = circuit(con, a.start, a.minutes, k=a.k, method=a.method)
        print_circuit(c, a.start, current_calf_rate(con))
        return
    plan = plan_route(con, a.start, a.minutes, round_trip=a.round_trip, k=a.k, method=a.method)
    print_plan(plan, a.start, a.minutes, a.round_trip)


if __name__ == "__main__":
    main()
