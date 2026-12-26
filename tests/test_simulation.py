"""End-to-end tests on the simulated world (known truth).
They take a few seconds; marked 'slow' (pytest -m "not slow" to skip them)."""
import pytest

import model as m
import simulator as sim
import validate


@pytest.fixture(scope="module")
def experiment(tmp_path_factory):
    db = tmp_path_factory.mktemp("sim") / "exp.db"
    """The world of made-up fixed times, where the respawn to find is known."""
    return sim.compare(seed=1, warmup_days=5, trial_days=10, db=str(db), verbose=False, regrowth="fixed")


@pytest.mark.slow
def test_robust_respawn_is_close_to_the_truth(experiment):
    res = m.summarize_respawn(m.respawn_intervals(m.load_observations(experiment["con"])))
    for tier, truth in sim.TIER_RESPAWN.items():
        if tier not in res["t"]:
            continue
        lo, hi = m.estimate(res, None, tier, "robust")[0]
        center = (lo + hi) / 2
        assert abs(center - truth) / truth < 0.15, (tier, center, truth)


@pytest.mark.slow
def test_route_beats_random(experiment):
    lo, _ = experiment["ic"]
    assert experiment["route"] > experiment["random"]
    assert lo > 0, "the 95% CI of the difference should exclude zero"


@pytest.mark.slow
def test_calibrated_model_passes_backtest(experiment):
    rows = m.load_observations(experiment["con"])
    r = validate.evaluate(rows, "robust")
    checks, ok = validate.verdict(r)
    assert ok, checks


@pytest.mark.slow
def test_game_times_predict_well_in_a_world_with_those_times(tmp_path):
    for seed in (1, 2, 3):
        r = sim.compare(seed=seed, db=str(tmp_path / f"{seed}.db"), verbose=False)
        rows = [x for x in m.load_observations(r["con"]) if x["resource"] != "mammoth"]
        game, robust = (validate.evaluate(rows, how) for how in ("game", "robust"))
        checks, ok = validate.verdict(game)
        assert ok, (seed, checks)
        assert game["brier"] < robust["brier"], seed


@pytest.mark.slow
def test_simulation_is_reproducible(tmp_path):
    a = sim.compare(seed=7, warmup_days=2, trial_days=2, db=str(tmp_path / "a.db"), verbose=False)
    b = sim.compare(seed=7, warmup_days=2, trial_days=2, db=str(tmp_path / "b.db"), verbose=False)
    assert a["raw"] == b["raw"]


@pytest.mark.slow
def test_mammoth_circuit_beats_going_spot_to_spot(tmp_path):
    r = sim.compare_hunt(seed=1, db=str(tmp_path / "hunt.db"), verbose=False)
    assert r["route"] > r["free"]
    assert r["ic"][0] > 0
    ivs = [i for i in m.respawn_intervals(m.load_observations(r["con"])) if i["resource"] == "mammoth"]
    lo, hi = m.estimate(m.summarize_respawn(ivs), "mammoth", 8)[0]
    assert lo < sum(sim.MAMMOTH_RESPAWN) / 2 < hi     # the window contains the real mean respawn
