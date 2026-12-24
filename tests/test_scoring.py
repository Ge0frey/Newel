"""F2: honest work pays, tricks don't. Judged on 400 real buoys."""

from types import SimpleNamespace

import numpy as np
import pytest

from newel.backtest import best_spread, gains
from newel.paths import fan
from newel.score import FLOOR, crowds, gain, losses, pay, weights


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


@pytest.fixture(scope="module")
def field(archive):
    """Seven rounds with whichever miners are given: {name: pay}, and {name: how many shared each round's payment}."""
    a, rng = archive, np.random.default_rng(21)
    names = ("free", "good", "seen12", "seen6")
    spread = {k: best_spread(a.centre[k], a.truth, a.date, np.random.default_rng(1))[0] for k in names}
    free = losses(fan(a.centre["free"], spread["free"], rng), a.truth)

    def play(sets):
        got, shared = {k: [] for k in sets}, {k: [] for k in sets}
        lost = {k: losses(p, a.truth) for k, p in sets.items()}
        for w in range(7):
            on = a.date == w
            won = {k: gain([x[on] for x in lost[k]], [x[on] for x in free])[2] for k in sets}
            crowd = crowds({k: p[on] for k, p in sets.items()}, won)
            for k in sets:
                got[k].append(won[k])
                shared[k].append(crowd[k])
        return {k: pay(got[k], shared[k]) for k in sets}, shared

    honest = {k: fan(a.centre[k], spread[k], rng) for k in names[1:]}
    return SimpleNamespace(play=play, honest=honest, spread=spread["good"], rng=rng)


def moved(paths, km, rng, only=slice(None)):
    """The same paths, carried off by `km` after 48 hours, each buoy in its own direction."""
    way = rng.normal(size=(len(paths), 2))
    way *= km / np.linalg.norm(way, axis=1, keepdims=True)
    out = paths.copy()
    out[:, only] += way[:, None, :, None] * (np.arange(73) / 48)
    return out


def test_near_copies_split_one_payment_and_other_miners_keep_theirs(archive, field):
    """F10.1: ten accounts run one model. Some only draw their own offsets, the others move them too."""
    alone, shared = field.play(field.honest)
    assert all(set(s) == {1} for s in shared.values()), "honest strategies share nothing, on any day"
    assert min(alone.values()) > FLOOR

    others = {k: p for k, p in field.honest.items() if k != "good"}
    drawn = [fan(archive.centre["good"], field.spread, field.rng) for _ in range(10)]
    flood = {f"account {i}": moved(p, i % 2, field.rng) for i, p in enumerate(drawn)}
    pays, shared = field.play(others | flood)
    assert {k: pays[k] for k in others} == {k: alone[k] for k in others}
    assert all(set(shared[k]) == {1} for k in others)
    assert all(set(shared[k]) == {10} for k in flood)
    assert sum(pays[k] for k in flood) == pytest.approx(alone["good"], rel=0.05)


def test_one_path_thrown_far_away_does_not_make_a_copy_look_different(archive, field):
    """It costs almost no score and would move the average of the paths by 5 km, so the rule looks at the median."""
    alone, _ = field.play(field.honest)
    drawn = [fan(archive.centre["good"], field.spread, field.rng) for _ in range(10)]
    pays, _ = field.play({i: moved(p, 100, field.rng, only=slice(1)) for i, p in enumerate(drawn)})
    assert sum(pays.values()) < 2 * alone["good"]


def test_a_copy_that_earns_nothing_takes_nothing_from_the_miner_it_copies(field):
    gambler = np.median(field.honest["good"], 1, keepdims=True).repeat(20, 1)
    alone, _ = field.play(field.honest)
    pays, shared = field.play({**field.honest, "gambler": gambler})
    assert pays == {**alone, "gambler": 0}
    assert set(shared["good"]) == {1}


def test_a_shared_round_pays_its_part_and_a_loss_is_never_shared():
    assert pay([0.14] * 7, [1] * 7) == pytest.approx(0.14)
    assert pay([0.14] * 7, [2] * 7) == pytest.approx(0.07)
    assert pay([0.14] * 7, [7] * 7) == pytest.approx(0.02)
    assert pay([0.14] * 7, [20] * 7) == pytest.approx(0.007)  # the floor asks whether it was luck, not how many share
    assert pay([0.21, 0.21, -0.07], [3, 1, 2]) == pytest.approx((0.07 + 0.21 - 0.07) / 7)
    assert pay([0.21] * 7, [2]) == pytest.approx((0.21 * 6 + 0.105) / 7)  # rounds from before the rule count in full


def test_weights_follow_pay_and_go_to_the_owner_when_nobody_earned_any():
    assert weights({"a": 0.3, "b": 0.1, "c": 0}, "owner") == pytest.approx({"a": 0.75, "b": 0.25})
    assert weights({"a": 0, "b": 0}, "owner") == {"owner": 1}
    assert weights({}, "owner") == {"owner": 1}
