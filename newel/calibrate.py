"""Works out the frozen numbers: each strategy's spread, the safety margins and the limits for staying silent.

    python -m newel.calibrate            prints how the margins do on dates they weren't tuned on
    python -m newel.calibrate --write m1 also freezes them in newel/margins/m1.json, once

A margin is the smallest widening for which at least 9 in 10 real arrivals came after the promise. Arrivals, not all
lines: most lines are never reached, and counting them would flatter the result.
"""

import json
import sys
from pathlib import Path

import numpy as np

from .backtest import DATES, HELD, Archive, best_spread
from .paths import HOURS, along, fan, first_crossing
from .promise import disagreement
from .score import DISTANCES, RISK

WIDEN = np.arange(0.6, 4.01, 0.1)
SEEDS = 5
# What the paying miners know in each case, with their nominal weights: "good" corrects from the longest history
# there is, "simple" from the last 6 hours. With one sighting both can only follow the free model.
MIX = {"one": {"free": 1.0}, "6": {"seen6": 1.0}, "12": {"seen12": 1.0}, "24": {"good": 0.6, "seen6": 0.4}}


def promised(centres, spreads, weights, heading, distance, seed):
    """(widenings, buoys): the promise for each widening, the weighted hour by which a tenth of the mixed paths have
    crossed."""
    rng = np.random.default_rng(seed)
    sets = [along(fan(centres[n], spreads[n], rng), heading) for n in weights]
    paths = np.concatenate(sets, 1)
    w = np.concatenate([np.full(s.shape[1], weights[n] / s.shape[1]) for n, s in zip(weights, sets, strict=True)])
    middle = (paths * w[None, :, None]).sum(1, keepdims=True)
    out = []
    for k in WIDEN:
        crossed = first_crossing(middle + k * (paths - middle), distance)
        order = np.argsort(crossed, 1)
        at = (np.cumsum(w[order], 1) >= RISK - 1e-9).argmax(1)
        hour = np.take_along_axis(crossed, np.take_along_axis(order, at[:, None], 1), 1)[:, 0]
        out.append(np.minimum(hour, HOURS))
    return np.stack(out)


def smallest_margin(table, arrived, use):
    """Index of the smallest widening that keeps 9 in 10 of the real arrivals selected by `use`."""
    early = (arrived[use] < table[:, :, use]).mean((1, 2))
    good = np.where(early <= 1 - HELD)[0]
    return good[0] if len(good) else len(WIDEN) - 1


def main():
    a = Archive()
    heading = np.degrees(np.arctan2(a.drift[:, 1], a.drift[:, 0])) % 360  # straight ahead: the hard case
    reached = along(a.truth, heading)
    apart = disagreement([a.centre[n][:, :, 72] for n in ("drift", "free", "good")])
    moved = np.linalg.norm(a.centre["free"][:, :, 72], axis=1)
    tuned = {n: best_spread(c, a.truth, a.date, np.random.default_rng(1)) for n, c in a.centre.items()}
    each, overall = {n: t[0] for n, t in tuned.items()}, {n: t[1] for n, t in tuned.items()}
    quiet = {
        "one": np.concatenate([moved[a.date == w] > np.quantile(moved[a.date != w], 0.8) for w in range(len(DATES))]),
        "two": np.concatenate([apart[a.date == w] > np.quantile(apart[a.date != w], 0.8) for w in range(len(DATES))]),
    }
    frozen = {
        "version": "",
        "spread_km": overall,
        "spread": {},
        "guess": {},
        "silent_apart_km": round(float(np.quantile(apart, 0.8)), 2),
        "silent_fast_km": round(float(np.quantile(moved, 0.8)), 2),
        "tuned_on": list(DATES),
        "buoys": len(a.truth),
    }
    print(f"{len(a.truth)} buoys, straight-ahead lines. Judged on dates the margin wasn't tuned on.")
    for name, mix in {**MIX, "simple guess": {"drift": 1.0}}.items():
        silent = quiet["one" if name == "one" else "two"]
        store = frozen["guess"] if name == "simple guess" else frozen["spread"].setdefault(name, {})
        for d in DISTANCES:
            arrived = first_crossing(reached, d)
            real = arrived <= HOURS
            loo = np.stack([promised(a.centre, each, mix, heading, d, s) for s in range(SEEDS)], 1)
            out = np.empty(len(real))
            for w in range(len(DATES)):
                pick = smallest_margin(loo, arrived, real & (a.date != w))
                out[a.date == w] = loo[pick][:, a.date == w].mean(0)
            kept, speaks = arrived >= out, ~silent
            days = [100 * kept[real & speaks & (a.date == w)].mean() for w in range(len(DATES))]
            whole = np.stack([promised(a.centre, overall, mix, heading, d, s) for s in range(SEEDS)], 1)
            store[str(d)] = round(float(WIDEN[smallest_margin(whole, arrived, real)]), 2)
            print(
                f"  {name:12s} {d} km: margin {store[str(d)]:.1f} | promise {out[speaks].mean():4.1f} h | held "
                f"{100 * kept[real & speaks].mean():.0f}% of {(real & speaks).sum()} arrivals, worst date "
                f"{min(days):.0f}% | silent on {100 * silent.mean():.0f}%, would have "
                f"held {100 * kept[real & silent].mean():.0f}%"
            )
    if "--write" in sys.argv:
        frozen["version"] = sys.argv[sys.argv.index("--write") + 1]
        out = Path(__file__).parent / "margins" / f"{frozen['version']}.json"
        with out.open("x") as f:  # frozen: an existing version is never overwritten
            json.dump(frozen, f, indent=1)
        print("frozen in", out.name)


if __name__ == "__main__":
    main()
