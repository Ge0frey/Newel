"""Rule 1: what a miner earns.

Each miner hands in 20 paths for every buoy. They earn a path score, for landing near where the buoy really went
without being too sure, and a promise score, for the deadline those same paths imply. Both count only as a gain
over the free ocean model.
"""

import numpy as np

from .paths import HOURS, first_crossing

CHECK_HOURS = (24, 48, 72)
DISTANCES = (15, 25, 40)
RING = np.arange(8) * np.pi / 4  # eight lines around each buoy, so no direction can be favored
RING_UNITS = np.stack([np.cos(RING), np.sin(RING)])
RISK = 0.1  # the promise is the hour by which 1 path in 10 has crossed
PATH_SHARE, PROMISE_SHARE = 0.8, 0.2
ROUNDS_AVERAGED = 7
FLOOR = 0.02  # a copy of the free model with its own random offsets strays this far from zero about once in 10,000


def path_loss(paths, truth):
    """Energy score per buoy, km, averaged over 24, 48 and 72 h: mean distance to the truth, minus half the mean
    distance between the paths themselves. Lowest for a set that is as spread out as its real errors."""
    m = paths.shape[1]
    total = 0
    for t in CHECK_HOURS:
        a = paths[:, :, :, t]
        miss = np.linalg.norm(a - truth[:, None, :, t], axis=2).mean(1)
        apart = np.linalg.norm(a[:, :, None] - a[:, None], axis=3).sum((1, 2)) / (m * (m - 1))
        total = total + miss - 0.5 * apart
    return total / len(CHECK_HOURS)


def promise_loss(paths, truth):
    """Mean cost per buoy, in hours, of the promise a set implies on 24 lines (8 directions, 3 distances). An hour
    broken costs nine times an hour left unused, so the honest answer is the cheapest."""
    k = round(RISK * paths.shape[1]) - 1
    ring_paths = np.einsum("nmct,cd->nmdt", paths, RING_UNITS)
    ring_truth = np.einsum("nct,cd->ndt", truth, RING_UNITS)
    total = 0
    for d in DISTANCES:
        promised = np.minimum(np.sort(first_crossing(ring_paths, d), 1)[:, k], HOURS)
        arrived = np.minimum(first_crossing(ring_truth, d), HOURS)
        cost = np.where(arrived < promised, (1 - RISK) * (promised - arrived), RISK * (arrived - promised))
        total = total + cost.mean(1)
    return total / len(DISTANCES)


def losses(paths, truth):
    return path_loss(paths, truth), promise_loss(paths, truth)


def gain(mine, free):
    """(paths, promise, both) as shares of the free model's loss removed. 0 is the free model, 1 is perfect."""
    a, b = (1 - m.mean() / f.mean() for m, f in zip(mine, free, strict=True))
    return a, b, PATH_SHARE * a + PROMISE_SHARE * b


def pay(gains):
    """Average gain over the last seven rounds, oldest first. A missed round is None and counts as 0. An average under
    2% pays nothing: that much can be luck, and many lucky accounts would add up."""
    last = [g or 0.0 for g in gains][-ROUNDS_AVERAGED:]
    average = sum(last) / ROUNDS_AVERAGED
    return average if average >= FLOOR else 0.0


def weights(pays, owner):
    """{hotkey: share} in proportion to pay. If nobody beat the free model, the owner gets it all, and the chain
    burns what is directed at the owner."""
    total = sum(pays.values())
    if total <= 0:
        return {owner: 1.0}
    return {k: v / total for k, v in pays.items() if v > 0}
