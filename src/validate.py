"""Does the model predict well? Walk-forward backtest on your own data.

For each day D the model is fitted ONLY on what was logged before D and predicts, for each time
you returned to a node you had left empty, the probability of finding it full. That is then
compared with what you actually found. It never uses the future.

  python src/validate.py                   # compare both methods against a baseline
  python src/validate.py --since 2026-12-20

Metrics:
  Brier        mean squared error of the probability (0 = perfect; lower is better).
  Baseline     always predict the historical rate of "I found it full". The model has to
               beat it; otherwise it adds nothing.
  Calibration  for each probability range, how often the node was actually full.
  ECE          average calibration error: |predicted probability - actual frequency|, weighted
               by number of cases. If it says 60%, it should happen ~60% of the time.
"""
import argparse
import datetime as dt
from collections import defaultdict

import model as m
from db import connect

# Acceptance criteria
MIN_BRIER_IMPROVEMENT = 0.10  # the model must lower the Brier score by at least 10% vs the baseline
ECE_MAX = 0.10                # calibration error: what it says vs what happens, ≤ 10 points
MIN_PREDICTIONS = 50


def backtest(rows, method, since=None, calibrate=True):
    """List of (p, y, ts): p = predicted probability, y = 1 if it was full."""
    if not rows:
        return []
    day = lambda r: m.parse_ts(r["ts"]).date()
    days = sorted({day(r) for r in rows})
    cache = {}

    def model_until(d):
        if d not in cache:
            cutoff = dt.datetime.combine(d, dt.time(), tzinfo=dt.timezone.utc)
            previous = [r for r in rows if m.parse_ts(r["ts"]) < cutoff]
            res = m.summarize_respawn(m.respawn_intervals(previous))
            pmax = m.p_max_by_color(previous, res, method) if calibrate else None
            cache[d] = (res, pmax)
        return cache[d]

    out = []
    for obs in m.by_node(rows).values():
        for i in range(1, len(obs)):
            o = obs[i]
            d = day(o)
            if d == days[0] or (since and d < since):
                continue  # no model yet on the first day
            state = m.current_state(obs[:i])
            if state is None or state[0] != "empty":
                continue
            res, pmax = model_until(d)
            window, _ = m.estimate(res, o["resource"], o["tier"], method)
            if window is None:
                continue
            ts = m.parse_ts(o["ts"])
            p_max = m.pmax_for(pmax, o["resource"], o["color"]) if pmax is not None else m.P_MAX
            out.append((m.prob_full(state, window, ts, p_max), int(o["state"] != "empty"), ts))
    return out


def brier(pairs):
    return sum((p - y) ** 2 for p, y, _ in pairs) / len(pairs)


def baseline(pairs):
    """Naive prediction: the rate of 'full' observed on previous days."""
    by_day = defaultdict(list)
    for p, y, ts in pairs:
        by_day[ts.date()].append(y)
    out, hist = [], []
    for d in sorted(by_day):
        rate = sum(hist) / len(hist) if hist else 0.5
        out += [(rate, y, None) for y in by_day[d]]
        hist += by_day[d]
    return out


def calibration(pairs, edges=(0, 0.2, 0.4, 0.6, 0.8, 1.0001)):
    rows = []
    for a, b in zip(edges, edges[1:]):
        sel = [(p, y) for p, y, _ in pairs if a <= p < b]
        if sel:
            rows.append((a, min(b, 1), len(sel), sum(p for p, _ in sel) / len(sel),
                          sum(y for _, y in sel) / len(sel)))
    return rows


def ece(calib):
    n = sum(f[2] for f in calib)
    return sum(f[2] * abs(f[3] - f[4]) for f in calib) / n if n else 0.0


def evaluate(rows, method, since=None, calibrate=True):
    pairs = backtest(rows, method, since, calibrate)
    if not pairs:
        return None
    base = baseline(pairs)
    calib = calibration(pairs)
    return dict(n=len(pairs), brier=brier(pairs), brier_base=brier(base),
                calib=calib, ece=ece(calib))


def verdict(r):
    improvement = 1 - r["brier"] / r["brier_base"] if r["brier_base"] else 0
    checks = [
        (f"at least {MIN_PREDICTIONS} predictions evaluated", r["n"] >= MIN_PREDICTIONS),
        (f"Brier {improvement:+.0%} vs baseline (needs ≥ {MIN_BRIER_IMPROVEMENT:.0%})", improvement >= MIN_BRIER_IMPROVEMENT),
        (f"calibration error {r['ece']:.1%} (needs ≤ {ECE_MAX:.0%})", r["ece"] <= ECE_MAX),
    ]
    return checks, all(ok for _, ok in checks)


def main():
    p = argparse.ArgumentParser(description="Respawn model backtest")
    p.add_argument("--since", type=dt.date.fromisoformat)
    a = p.parse_args()
    rows = m.load_observations(connect())
    for method, calibrate in (("game", True), ("robust", True), ("interval", True), ("robust", False)):
        r = evaluate(rows, method, a.since, calibrate)
        print(f"\n== Method: {method}{'' if calibrate else ' WITHOUT competition calibration'} ==")
        if r is None:
            print("No predictions to evaluate: it takes at least 2 days with return visits.")
            continue
        print(f"Predictions: {r['n']}   Brier: {r['brier']:.3f}   baseline: {r['brier_base']:.3f}")
        print("Calibration (range -> average predicted vs actual % full):")
        for a_, b_, n, predicted, actual in r["calib"]:
            print(f"  {a_:>4.0%}-{b_:<5.0%} n={n:<5} predicted {predicted:>4.0%}  actual {actual:>4.0%}")
        checks, ok = verdict(r)
        for text, passed in checks:
            print(f"  [{'OK' if passed else '--'}] {text}")
        print("  => " + ("PASS" if ok else "NOT PASSING yet"))


if __name__ == "__main__":
    main()
