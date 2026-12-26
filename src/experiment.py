"""Field experiment: does the planned route beat playing as usual?

  python src/experiment.py draw      # tells you which strategy to use in the next session
  python src/experiment.py result    # compares 'route' vs 'free' with a confidence interval

Design:
  - Sessions of similar length (ideally 45-60 min), same starting zones and hours.
  - The strategy of each session is DRAWN in blocks of 2 (one route and one free, in random
    order), so neither is favored by the hour, the day or how tired you are.
  - Main metric: enchantment points harvested per hour (ENC_WEIGHT).
    Secondary metric: silver per hour, if you log it when closing the session.
  - Conclusion: the route wins if the 95% CI of the difference (route - free) lies entirely
    above 0. With fewer than MIN_SESSIONS per group, the script draws no conclusion.
"""
import argparse
import random
import statistics as st

import model as m
from db import connect

MIN_SESSIONS = 10
MIN_DURATION = 20  # minutes; shorter sessions do not count


def bootstrap_difference(a, b, n=4000, seed=0):
    """Difference of means (a - b) and its bootstrap 95% CI."""
    rng = random.Random(seed)
    diffs = sorted(st.mean(rng.choices(a, k=len(a))) - st.mean(rng.choices(b, k=len(b)))
                  for _ in range(n))
    return st.mean(a) - st.mean(b), diffs[int(0.025 * n)], diffs[int(0.975 * n)]


def sessions_with_metrics(con):
    """Metrics per session. Gathering: enchantment points/h. Hunt: mammoths/h (in 'points_per_h').
    Each session counts only what its player harvested: two people playing at once do not mix."""
    out = []
    for s in con.execute("SELECT * FROM sessions WHERE ended_at IS NOT NULL ORDER BY started_at"):
        dur = m.minutes(m.parse_ts(s["started_at"]), m.parse_ts(s["ended_at"]))
        if dur < MIN_DURATION:
            continue
        rows = con.execute(
            """SELECT o.enchantment, n.resource FROM observations o JOIN nodes n ON n.id = o.node_id
               WHERE o.state = 'harvested' AND o.ts >= ? AND o.ts <= ? AND o.player IS ?
                 AND COALESCE(o.enchantment, 0) < 4""",
            (s["started_at"], s["ended_at"], s["player"])).fetchall()
        if s["strategy"].startswith("hunt"):
            encs = [0 for r in rows if r["resource"] == "mammoth"]
            points = len(encs)
        else:
            encs = [r["enchantment"] or 0 for r in rows if m.family(r["resource"]) == "node"]
            points = sum(m.ENC_WEIGHT[e] for e in encs)
        out.append(dict(id=s["id"], strategy=s["strategy"], minutes=dur,
                        points_per_h=points * 60 / dur, nodes_per_h=len(encs) * 60 / dur,
                        silver_per_h=(s["silver"] * 60 / dur) if s["silver"] is not None else None))
    return out


ARMS = {"gathering": ("route", "free"), "hunt": ("hunt_route", "hunt_free")}


def draw(con, seed=None, mode="gathering"):
    """Blocks of 2: if the current block is half done, the missing one is next."""
    a, b = ARMS[mode]
    done = [s["strategy"] for s in con.execute(
        "SELECT strategy FROM sessions WHERE strategy IN (?, ?) ORDER BY started_at", (a, b))]
    if len(done) % 2 == 1:
        return b if done[-1] == a else a
    return random.Random(seed).choice((a, b))


def result(con, mode="gathering"):
    sess = sessions_with_metrics(con)
    ra, rb = ARMS[mode]
    unit = "mammoths/h" if mode == "hunt" else "points/h"
    groups = {e: [s for s in sess if s["strategy"] == e] for e in (ra, rb)}
    print(f"\n== Experiment: {ra} vs {rb} ==")
    for e, ss in groups.items():
        if ss:
            silver = [s["silver_per_h"] for s in ss if s["silver_per_h"] is not None]
            print(f"{e:<11} n={len(ss):<3} {unit} {st.mean(s['points_per_h'] for s in ss):6.1f}   "
                  f"nodes/h {st.mean(s['nodes_per_h'] for s in ss):5.1f}"
                  + (f"   silver/h {st.mean(silver):,.0f}" if silver else ""))
        else:
            print(f"{e:<11} n=0")
    a = [s["points_per_h"] for s in groups[ra]]
    b = [s["points_per_h"] for s in groups[rb]]
    if min(len(a), len(b)) < MIN_SESSIONS:
        print(f"More sessions needed: {MIN_SESSIONS} per group to reach a conclusion.")
        return None
    diff, lo, hi = bootstrap_difference(a, b)
    print(f"Difference {ra} - {rb}: {diff:+.1f} {unit} ({diff / st.mean(b):+.0%})  "
          f"95% CI [{lo:+.1f}, {hi:+.1f}]")
    if lo > 0:
        print("=> The planned route yields more, with enough evidence.")
    elif hi < 0:
        print("=> The route yields LESS: review the model parameters.")
    else:
        print("=> Inconclusive: keep adding sessions (another 10 per group).")
    return diff, lo, hi


def main():
    p = argparse.ArgumentParser(description="Route vs free experiment")
    p.add_argument("action", choices=("draw", "result"))
    p.add_argument("--mode", choices=tuple(ARMS), default="gathering")
    a = p.parse_args()
    con = connect()
    if a.action == "draw":
        e = draw(con, mode=a.mode)
        print(f"Next session: {e.upper()}")
        print(f"  python src/record.py session start {e} --zone \"<starting zone>\"")
        if e == "route":
            print("  python src/routes.py \"<starting zone>\" 60")
        elif e == "hunt_route":
            print("  python src/routes.py \"<starting zone>\" 90 --mode hunt   # and repeat the circuit")
    else:
        result(con, a.mode)


if __name__ == "__main__":
    main()
