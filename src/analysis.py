"""Reports on the logged data.

  python src/analysis.py              # everything
  python src/analysis.py respawn      # respawn times and enchantments
  python src/analysis.py zones        # hot zones ranking
  python src/analysis.py ready        # which empty nodes should be full by now
  python src/analysis.py mammoths     # mammoth spots, calf rate, mammoths per hour
  python src/analysis.py hunt         # other creatures without a fixed spot

Option: --method interval|robust (default: robust; see model.py)
"""
import argparse
import statistics as st
from collections import defaultdict

import model as m
from db import connect

VISIT_GAP_MIN = 30  # observations in a zone less than this far apart = same visit


def count_visits(times):
    times = sorted(times)
    return 1 + sum(1 for a, b in zip(times, times[1:]) if m.minutes(a, b) > VISIT_GAP_MIN)


# ---------------------------------------------------------------- respawn
def report_respawn(rows, method):
    ivs = m.respawn_intervals(rows)
    res = m.summarize_respawn(ivs)
    print("\n== Respawn times (minutes) ==")
    if not ivs:
        print("No complete cycles yet (harvested -> seen full again).")
        return
    print(f"{'resource':<9}{'tier':>5}{'n':>4}{'robust':>9}{'lo-hi medians':>16}"
          f"{'fastest':>12}{'window used':>15}")
    for (rec, tier), r in sorted(res["rt"].items()):
        window, source = m.estimate(res, rec, tier, method)
        mark = "" if source == "own" else f" ({source})"
        print(f"{rec:<9}{tier:>5}{r['n']:>4}{r['robust']:>9.0f}"
              f"{r['lo']:>8.0f}-{r['hi']:<7.0f}{r['min_hi']:>12.0f}"
              f"{window[0]:>8.0f}-{window[1]:.0f}{mark}")
    print(f"Groups with fewer than {m.MIN_CYCLES} cycles use the estimate of their tier or the global one.")

    print("\n-- Enchantment on respawn, by zone color --")
    for color, c in sorted(m.enc_distribution(ivs).items()):
        n = sum(c.values())
        dist = "  ".join(f".{e}: {c[e] / n:.0%}" for e in m.ENC_WEIGHT if c[e])
        print(f"{color:<9} (n={n})  {dist}")


# ---------------------------------------------------------------- zones
def zone_table(rows):
    by_zone = defaultdict(list)
    for r in rows:
        if m.family(r["resource"]) == "node":
            by_zone[r["zone"]].append(r)
    table = []
    for zone, obs in by_zone.items():
        visits = count_visits(m.parse_ts(r["ts"]) for r in obs)
        seen = [r for r in obs if r["state"] != "empty"]
        encs = [r["enchantment"] or 0 for r in seen]
        n_enc = sum(1 for e in encs if e > 0)
        weight = sum(m.ENC_WEIGHT[e] for e in encs if e > 0)
        table.append(dict(zone=zone, color=obs[0]["color"] or "?", visits=visits,
                          full=len(seen), enc=n_enc,
                          pct=n_enc / len(seen) if seen else 0,
                          enc_per_visit=n_enc / visits, score=weight / visits))
    return sorted(table, key=lambda d: d["score"], reverse=True)


def report_zones(rows):
    print("\n== Hot zones ==")
    print(f"{'zone':<28}{'color':<9}{'visits':>8}{'full':>9}{'% enc':>7}"
          f"{'enc/visit':>11}{'score':>9}")
    for d in zone_table(rows):
        print(f"{d['zone']:<28}{d['color']:<9}{d['visits']:>8}{d['full']:>9}"
              f"{d['pct']:>7.0%}{d['enc_per_visit']:>11.1f}{d['score']:>9.1f}")
    print("score = weighted enchanted nodes per visit (.1=1, .2=2, .3=4, .4=8). "
          "With fewer than 5 visits, take it with a grain of salt.")


# ---------------------------------------------------------------- ready
def report_ready(rows, method, now=None):
    now = now or m.utc_now()
    res = m.summarize_respawn(m.respawn_intervals(rows))
    pmax = m.p_max_by_color(rows, res, method)
    pending = []
    for obs in m.by_node(rows).values():
        state = m.current_state(obs)
        if state is None or state[0] == "full":
            continue
        u = obs[-1]
        window, source = m.estimate(res, u["resource"], u["tier"], method)
        p = m.prob_full(state, window, now, m.pmax_for(pmax, u["resource"], u["color"]))
        elapsed = m.minutes(state[1], now)
        left = max(0.0, window[0] - elapsed) if window else None
        pending.append((-p, u, elapsed, state[2], p, left, source))

    print("\n== Empty nodes: have they respawned? ==")
    if not pending:
        print("No empty nodes on record.")
        return
    print(f"{'zone':<28}{'node':<18}{'resource':<12}{'empty for':>11}{'P(full)':>12}")
    for _, u, elapsed, exact, p, left, source in sorted(pending, key=lambda x: x[0]):
        ago = f"{elapsed:.0f} min" + ("" if exact else "+")
        extra = f"   ~{left:.0f} min left" if left else ""
        note = "" if source == "own" else f"   [{source}]"
        print(f"{u['zone']:<28}{u['label']:<18}{u['resource'] + ' T' + str(u['tier']):<12}"
              f"{ago:>11}{p:>12.0%}{extra}{note}")
    print("'+' = you found it already empty, so it has been at least that long.")
    print("P(full) already discounts what other players usually take in each zone color: "
          + ", ".join(f"{c} {p:.0%}" for (f, c), p in sorted(pmax.items()) if f == "node"))


# ---------------------------------------------------------------- mammoths
def summarize_mammoths(con):
    kills = con.execute(
        """SELECT o.calf, o.minutes FROM observations o JOIN nodes n ON n.id = o.node_id
           WHERE n.resource = 'mammoth' AND o.state = 'harvested'""").fetchall()
    by_kind = {k: (n, calves) for k, n, calves in con.execute(
        """SELECT COALESCE(n.kind, 'common'), COUNT(*), COALESCE(SUM(o.calf), 0)
           FROM observations o JOIN nodes n ON n.id = o.node_id
           WHERE n.resource = 'mammoth' AND o.state = 'harvested' GROUP BY 1""")}
    n_kills = len(kills)
    calves = sum(k["calf"] or 0 for k in kills)
    mins = [k["minutes"] for k in kills if k["minutes"] is not None]
    hours, session_kills = 0.0, 0
    for s in con.execute("SELECT started_at, ended_at, player FROM sessions WHERE ended_at IS NOT NULL "
                         "AND strategy IN ('hunt_route', 'hunt_free')"):
        hours += m.minutes(m.parse_ts(s["started_at"]), m.parse_ts(s["ended_at"])) / 60
        session_kills += con.execute(
            """SELECT COUNT(*) FROM observations o JOIN nodes n ON n.id = o.node_id
               WHERE n.resource = 'mammoth' AND o.state = 'harvested' AND o.ts BETWEEN ? AND ?
                 AND o.player IS ?""",
            (s["started_at"], s["ended_at"], s["player"])).fetchone()[0]
    return dict(kills=n_kills, calves=calves, by_kind=by_kind, rate=m.calf_rate(*by_kind.get("common", (0, 0))),
                minutes_per_kill=st.mean(mins) if mins else None,
                kills_per_h=session_kills / hours if hours else None, hours=hours)


def report_mammoths(con, rows, method, now=None):
    now = now or m.utc_now()
    mam = [r for r in rows if r["resource"] == "mammoth"]
    print("\n== Mammoths ==")
    if not con.execute("SELECT 1 FROM nodes WHERE resource = 'mammoth'").fetchone():
        print("No mammoth spots on record (python src/record.py mammoth <zone> <spot> killed|alive|absent).")
        return
    res = m.summarize_respawn(m.respawn_intervals(rows))
    pmax = m.p_max_by_color(rows, res, method)
    window, source = m.estimate(res, "mammoth", 8, method)
    print(f"Estimated respawn: {window[0]:.0f}-{window[1]:.0f} min ({source})")
    print(f"{'zone':<28}{'spot':<14}{'visits':>8}{'killed':>8}{'% there':>9}{'P(now)':>9}")
    for obs in m.by_node(mam).values():
        u = obs[-1]
        seen = sum(1 for r in obs if r["state"] != "empty")
        killed = sum(1 for r in obs if r["state"] == "harvested")
        p = m.prob_full(m.current_state(obs), window, now, m.pmax_for(pmax, "mammoth", u["color"]))
        print(f"{u['zone']:<28}{u['label']:<14}{len(obs):>8}{killed:>8}"
              f"{seen / len(obs):>9.0%}{p:>9.0%}")
    r = summarize_mammoths(con)
    print(f"\nMammoths killed: {r['kills']}   calves: {r['calves']}"
          + (f"   average fight: {r['minutes_per_kill']:.1f} min" if r["minutes_per_kill"] else ""))
    for kind, (tier, chance) in m.MAMMOTHS.items():
        n, calves = r["by_kind"].get(kind, (0, 0))
        print(f"  {kind:<10}T{tier}  killed {n:>4}   calves {calves:>3}   game files: {chance:.3%} per kill, before the map bonus")
    if r["rate"]:
        p, lo, hi = r["rate"]
        n_common, calves = r["by_kind"]["common"]
        print(f"Calf rate, common T8: {p:.2%} per mammoth (95% CI: {lo:.2%} to {hi:.2%})")
        if calves == 0:
            print(f"  No calves yet: after {n_common} kills, the only sure thing is that the rate "
                  f"is below ~{hi:.1%}. Keep adding data.")
        else:
            for prob in (0.5, 0.9):
                n = m.kills_needed(p, prob)
                extra = f" (~{n / r['kills_per_h']:.0f} h of hunting)" if r["kills_per_h"] else ""
                print(f"  {prob:.0%} chance of at least one calf: {n} mammoths{extra}")
    if r["kills_per_h"]:
        print(f"Pace in hunting sessions: {r['kills_per_h']:.1f} mammoths/hour ({r['hours']:.1f} h on record)")


# ---------------------------------------------------------------- hunts
def report_hunts(con):
    rows = con.execute("SELECT * FROM hunts ORDER BY ts").fetchall()
    print("\n== Hunts ==")
    if not rows:
        print("No hunts on record (python src/record.py hunt ...).")
        return
    by_zone = defaultdict(list)
    for r in rows:
        by_zone[(r["zone"], r["creature"])].append(r)
    print(f"{'zone':<28}{'creature':<10}{'sights':>7}{'killed':>8}{'success':>8}"
          f"{'deaths':>8}{'hides/hunt':>12}{'min/hunt':>9}")
    for (zone, creature), rs in sorted(by_zone.items()):
        attempts = [r for r in rs if r["result"] in ("killed", "failed", "died")]
        killed = [r for r in rs if r["result"] == "killed"]
        deaths = sum(1 for r in rs if r["result"] == "died")
        success = len(killed) / len(attempts) if attempts else 0
        hides = st.mean(r["hides"] for r in killed if r["hides"] is not None) \
            if any(r["hides"] is not None for r in killed) else 0
        mins = [r["minutes"] for r in killed if r["minutes"] is not None]
        print(f"{zone:<28}{creature:<10}{len(rs):>7}{len(killed):>8}{success:>8.0%}"
              f"{deaths:>8}{hides:>12.1f}{(st.mean(mins) if mins else 0):>9.1f}")

    by_gear = defaultdict(list)
    for r in rows:
        if r["result"] in ("killed", "failed", "died"):
            by_gear[(r["gear"] or "?", r["tier"])].append(r)
    if by_gear:
        print("\n-- Solo success rate by gear and tier --")
        for (gear, tier), rs in sorted(by_gear.items()):
            ok = sum(1 for r in rs if r["result"] == "killed")
            print(f"{gear:<24} T{tier}  {ok}/{len(rs)} ({ok / len(rs):.0%})")


def main():
    p = argparse.ArgumentParser(description="Albion Online node analysis")
    p.add_argument("what", nargs="?", default="all",
                   choices=("all", "respawn", "zones", "ready", "mammoths", "hunt"))
    p.add_argument("--method", choices=("game", "robust", "interval"), default=m.DEFAULT_METHOD)
    a = p.parse_args()

    con = connect()
    rows = m.load_observations(con)
    if a.what not in ("hunt", "mammoths") and not rows:
        print("The database is empty. Start logging with record.py")
        return
    if a.what in ("all", "respawn"):
        report_respawn(rows, a.method)
    if a.what in ("all", "zones"):
        report_zones(rows)
    if a.what in ("all", "ready"):
        report_ready(rows, a.method)
    if a.what in ("all", "mammoths"):
        report_mammoths(con, rows, a.method)
    if a.what in ("all", "hunt"):
        report_hunts(con)


if __name__ == "__main__":
    main()
