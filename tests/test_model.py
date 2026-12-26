import datetime as dt

import pytest

import model as m
from conftest import T0, row


def test_interval_with_empty_sightings_in_between():
    rows = [row(1, 0, "harvested", 1), row(1, 10, "empty"), row(1, 20, "empty"),
             row(1, 35, "full", 2)]
    (iv,) = m.respawn_intervals(rows)
    assert (iv["lo"], iv["hi"], iv["enc"]) == (20, 35, 2)


def test_harvests_chain_cycles():
    rows = [row(1, 0, "harvested"), row(1, 40, "harvested"), row(1, 75, "harvested")]
    ivs = m.respawn_intervals(rows)
    assert [(i["lo"], i["hi"]) for i in ivs] == [(0, 40), (0, 35)]


def test_ignores_cycles_not_started_by_a_harvest():
    rows = [row(1, 0, "full"), row(1, 10, "empty"), row(1, 50, "full")]
    assert m.respawn_intervals(rows) == []


def test_cycles_do_not_mix_across_nodes():
    rows = [row(1, 0, "harvested"), row(2, 30, "full")]
    assert m.respawn_intervals(rows) == []


def cycles(his, resource="wood", tier=6):
    return [dict(resource=resource, tier=tier, color="red", lo=0, hi=h, enc=0) for h in his]


def test_robust_ignores_long_cycles():
    res = m.summarize_respawn(cycles([30, 31, 33, 35, 400, 900]))
    (lo, hi), source = m.estimate(res, "wood", 6, "robust")
    assert source == "own"
    assert 27 <= lo < 30 <= hi <= 34


def test_fallback_to_tier_and_global():
    res = m.summarize_respawn(cycles([30, 31, 32], "wood", 6) + cycles([50], "fiber", 6)
                            + cycles([60, 61, 62], "stone", 7))
    assert m.estimate(res, "fiber", 6, "robust")[1] == "tier"
    assert m.estimate(res, "hide", 8, "robust")[1] == "global"
    assert m.estimate(m.summarize_respawn([]), "wood", 6, "robust") == (None, "no data")


def test_current_state():
    assert m.current_state([]) is None
    assert m.current_state([row(1, 0, "full")])[0] == "full"
    e = m.current_state([row(1, 0, "harvested"), row(1, 10, "empty")])
    assert e[0] == "empty" and e[2] is True and e[1] == T0
    e = m.current_state([row(1, 0, "full"), row(1, 10, "empty"), row(1, 20, "empty")])
    assert e[2] is False and e[1] == T0 + dt.timedelta(minutes=10)


def test_prob_full_is_monotonic_and_bounded():
    state = ("empty", T0, True)
    ps = [m.prob_full(state, (20, 40), T0 + dt.timedelta(minutes=x)) for x in range(0, 80, 5)]
    assert ps == sorted(ps)
    assert ps[0] == m.P_MIN and ps[-1] == m.P_MAX
    assert m.prob_full(state, (20, 40), T0 + dt.timedelta(minutes=90), p_max=0.6) == 0.6
    assert m.prob_full(None, None, T0) == m.P_NO_DATA


def test_p_max_learns_competition():
    rows = []
    # 30 return visits past the window: 12 full -> 40%
    for i in range(30):
        rows += [row(i, 0, "harvested", color="black"),
                  row(i, 100, "harvested" if i < 12 else "empty", color="black")]
    res = m.summarize_respawn(cycles([30, 31, 32]))
    pmax = m.p_max_by_color(rows, res, "robust")
    assert pmax[("node", "black")] == pytest.approx(0.4)
    assert pmax[("node", "yellow")] == m.P_MAX  # no data, default value


def test_game_times_by_tier():
    p = lambda resource, tier, minutes: m.regrown(m.game_window(resource, tier), minutes)
    assert p("wood", 5, 5) == 0 and p("wood", 5, 12) == pytest.approx(0.5) and p("wood", 5, 18) == 1
    # T7: one chance in 15 every 15 minutes. Half an hour later it is almost surely still empty
    assert p("ore", 7, 30) < 0.12 and 0.4 < p("ore", 7, 150) < 0.6 and p("ore", 7, 600) > 0.9
    assert p("fiber", 8, 240) < p("fiber", 7, 240) < p("fiber", 6, 240)
    assert p("hide", 8, 23) == 1  # an animal, not a node
    for tier in m.REGROWTH:
        ps = [p("wood", tier, t) for t in range(0, 1500, 7)]
        assert ps == sorted(ps) and 0 <= ps[0] and ps[-1] <= 1
        assert p("wood", tier, m.game_window("wood", tier)[1]) >= 0.9 - 1e-9


def test_with_the_game_times_the_t7_is_not_sent_back_in_half_an_hour():
    # the old model learned a short time from the T5 and used it for the T7 too
    res = m.summarize_respawn(cycles([12, 13, 14], "ore", 5) + cycles([900], "ore", 7))
    now, state = T0 + dt.timedelta(minutes=30), ("empty", T0, True)
    old, new = (m.prob_full(state, m.estimate(res, "ore", 7, how)[0], now, 0.6) for how in ("robust", "game"))
    assert old == 0.6 and new < 0.1


def test_game_times_learn_how_much_the_others_leave():
    rows = []
    for i in range(60):  # a T5 after 40 minutes has been refilled for sure; found in 1 of every 4 visits
        rows += [row(i, 0, "harvested", color="red", tier=5), row(i, 40, "harvested" if i % 4 == 0 else "empty", color="red", tier=5)]
    pmax = m.p_max_by_color(rows, m.summarize_respawn([]))
    assert pmax[("node", "red")] == pytest.approx((15 + 3) / 65) and pmax[("node", "black")] == pytest.approx(0.6)


def test_robust_withstands_contaminated_empties():
    # Real R ~30. Two cycles with a late 'empty' (another player harvested it after it
    # respawned): the 'interval' median shifts, consistency does not.
    ivs = [dict(resource="wood", tier=6, color="red", lo=lo, hi=hi, enc=0)
           for lo, hi in [(25, 31), (28, 33), (26, 30), (29, 36), (80, 95), (70, 88)]]
    res = m.summarize_respawn(ivs)
    (lo, hi), _ = m.estimate(res, "wood", 6, "robust")
    assert 27 <= (lo + hi) / 2 <= 33
    (lo_i, hi_i), _ = m.estimate(res, "wood", 6, "interval")
    assert lo_i > 27  # the median of the lower bounds was already dragged


def test_mammoth_does_not_mix_with_nodes_and_uses_prior_window():
    # many T8 node cycles of ~40 min: the T8 mammoth must NOT inherit them
    ivs = [dict(resource="wood", tier=8, color="black", lo=38, hi=41, enc=0) for _ in range(5)]
    res = m.summarize_respawn(ivs)
    assert m.estimate(res, "mammoth", 8) == (m.PRIOR_WINDOW["mammoth"], "prior")
    ivs += [dict(resource="mammoth", tier=8, color="black", lo=lo, hi=hi, enc=0)
            for lo, hi in [(8, 16), (10, 19), (12, 15), (9, 21)]]
    (lo, hi), source = m.estimate(m.summarize_respawn(ivs), "mammoth", 8)
    assert source == "own" and hi - lo > 10   # wide window: variable respawn


def test_calf_rate_and_kills_needed():
    assert m.calf_rate(0, 0) is None
    p, lo, hi = m.calf_rate(200, 2)
    assert p == 0.01 and lo < 0.01 < hi
    p, lo, hi = m.calf_rate(100, 0)
    assert p == 0 and hi <= 0.03                   # rule of 3
    assert m.kills_needed(0.01, 0.5) == 69         # 1 - 0.99^69 ≈ 50%
    assert m.kills_needed(0.01, 0.9) == 230
    assert m.kills_needed(0) is None


# ---------------------------------------------------------------- enchantment odds of the game
CATALOG = {"maps": {"Known": "RED"}, "enchant": {"RED": {"5": [0.7, 0.24, 0.05, 0.01], "*": [0.94, 0.05, 0.01, 0.0]}}}


def harvest(n, enc, tier=5, zone="Known"):
    return [row(i, i, "harvested", enc, tier=tier, zone=zone) for i in range(n)]


def test_enchantment_starts_from_the_game_table():
    weight = lambda tier, zone="Known": m.enc_weight(CATALOG, {}, zone, tier)
    assert weight(5) == pytest.approx(0.7 * 0.25 + 0.24 + 0.05 * 2 + 0.01 * 4)
    assert weight(6) == pytest.approx(0.94 * 0.25 + 0.05 + 0.01 * 2)
    assert weight(3) == m.ENC_WEIGHT[0]            # T1 to T3 are never enchanted
    assert weight(5, "Made up") is None            # falls back to the color average


def test_enchantment_moves_towards_your_harvests():
    start = m.enc_weight(CATALOG, {}, "Known", 5)
    few, many = (m.enc_weight(CATALOG, m.enc_by_prior(harvest(n, 2), CATALOG), "Known", 5) for n in (5, 3000))
    assert start < few < many and many == pytest.approx(m.ENC_WEIGHT[2], abs=0.05)
    # another tier has other odds: those harvests say nothing about it
    assert m.enc_weight(CATALOG, m.enc_by_prior(harvest(50, 2), CATALOG), "Known", 6) == m.enc_weight(CATALOG, {}, "Known", 6)


def test_a_node_seen_full_does_not_count_as_not_enchanted():
    rows = [row(i, i, "full", None, tier=5, zone="Known") for i in range(50)]
    assert not m.enc_by_prior(rows, CATALOG)
