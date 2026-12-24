"""F2: honest work pays, tricks don't. Judged on 400 real buoys."""

import numpy as np
import pytest

from newel.backtest import best_spread, gains
from newel.paths import fan
from newel.score import FLOOR, gain, losses, pay, weights


@pytest.fixture(scope="module")
def table(archive):
    return gains(archive)


# Measured before this code was written, by a separate script: gain over the free model in percent.
APPROVED = {
    "still": -52.6,
    "drift": -21.6,
    "free": 0,
    "good": 17.4,
    "seen6": 11.0,
    "seen12": 15.5,
    "overstates movement 15%": 10.9,
    "understates movement 15%": 19.0,
    "half the honest spread": 13.4,
    "double the honest spread": 0.3,
    "one path, no spread": -13.8,
}


@pytest.mark.parametrize("name", APPROVED)
def test_archived_gains_are_reproduced(table, name):
    assert 100 * table[name][2] == pytest.approx(APPROVED[name], abs=1)


def test_cheats_earn_less_than_the_honest_miner(archive):
    a, rng = archive, np.random.default_rng(3)
    spread = {k: best_spread(a.centre[k], a.truth, a.date, np.random.default_rng(1))[0] for k in ("free", "good")}
    free = losses(fan(a.centre["free"], spread["free"], rng), a.truth)
    honest = fan(a.centre["good"], spread["good"], rng)
    ahead = a.drift / np.maximum(np.linalg.norm(a.drift, axis=1, keepdims=True), 1e-9)
    at_once = np.where(np.arange(73) > 0, 60.0, 0.0)  # every line is crossed in the first hour
    cheats = {
        "always zero": (ahead[:, None, :, None] * at_once).repeat(20, 1),
        "always 72 hours": np.zeros_like(honest),
        "overstated movement": fan(a.centre["good"] * 1.5, spread["good"], rng),
        "one path only": honest[:, :1].repeat(20, 1),
        "a copy of the free model": fan(a.centre["free"], spread["free"], rng),
    }
    fair = gain(losses(honest, a.truth), free)[2]
    earned = {k: gain(losses(p, a.truth), free)[2] for k, p in cheats.items()}
    assert fair > 0.1
    assert all(g < fair for g in earned.values()), earned


def test_pay_averages_seven_rounds_and_counts_a_missed_one_as_zero():
    assert pay([0.7]) == pytest.approx(0.1)
    assert pay([9, 0.14, None, 0.14, 0.14, 0.14, 0.14, 0.14]) == pytest.approx(0.12)
    assert pay([-0.5, 0.1]) == 0
    assert pay([0.13]) == 0 and pay([0.15]) > FLOOR  # one round alone has to be a good one


def test_a_hundred_redrawn_copies_of_the_free_model_earn_nothing(archive):
    """Each copies the free model but draws its own offsets, so it isn't identical, and some are lucky."""
    a, rng = archive, np.random.default_rng(11)
    spread = {k: best_spread(a.centre[k], a.truth, a.date, np.random.default_rng(1))[0] for k in ("free", "good")}
    free = losses(fan(a.centre["free"], spread["free"], rng), a.truth)

    def seven_rounds(paths):
        mine = losses(paths, a.truth)
        return [gain([x[a.date == w] for x in mine], [x[a.date == w] for x in free])[2] for w in range(7)]

    copies = [seven_rounds(fan(a.centre["free"], spread["free"], rng)) for _ in range(100)]
    assert sum(np.mean(c) > 0 for c in copies) > 20  # without a floor many of them would be paid
    assert sum(pay(c) for c in copies) == 0
    assert pay(seven_rounds(fan(a.centre["good"], spread["good"], rng))) > 0.1


def test_weights_follow_pay_and_go_to_the_owner_when_nobody_earned_any():
    assert weights({"a": 0.3, "b": 0.1, "c": 0}, "owner") == pytest.approx({"a": 0.75, "b": 0.25})
    assert weights({"a": 0, "b": 0}, "owner") == {"owner": 1}
    assert weights({}, "owner") == {"owner": 1}
