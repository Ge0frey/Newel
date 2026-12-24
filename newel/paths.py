"""Sets of possible paths. A path is hourly km north and east of the start, for 72 hours."""

import numpy as np

HOURS = 72
H = np.arange(HOURS + 1)
PATHS = 20
GROWTH = (H / 24) ** 0.8  # how a spread that is s km after a day widens with time


def fan(centre, spread_km, rng):
    """(n, 20, 2, 73): each centre line (n, 2, 73) with 10 random offsets and their mirror images."""
    z = rng.normal(size=(len(centre), PATHS // 2, 2))
    z = np.concatenate([z, -z], 1)
    return centre[:, None] + z[:, :, :, None] * np.reshape(spread_km, (-1, 1, 1, 1)) * GROWTH


def even_fan(centre, spread_km, turned=0.0):
    """(20, 2, 73): one centre line (2, 73) with the same spread as `fan`, but offsets laid out evenly, not
    drawn: ten distances that split a bell curve into equal parts, each a golden angle further round, and their mirror
    images. With only 20 paths, a new draw moves a deadline by hours, and nobody should get two answers to one question.
    `turned` (radians) keeps two miners' offsets off each other."""
    n = PATHS // 2
    far = np.sqrt(-2 * np.log(1 - (np.arange(n) + 0.5) / n))
    far *= np.sqrt(2 / np.mean(far**2))
    angle = np.arange(n) * np.pi * (3 - np.sqrt(5)) + turned
    z = np.stack([far * np.cos(angle), far * np.sin(angle)], 1)
    return centre + np.concatenate([z, -z])[:, :, None] * spread_km * GROWTH


def first_crossing(along, distance):
    """Hours until a series of km along some direction first reaches a distance: between two hourly values it is
    interpolated. 73 or more means not within 72 hours."""
    over = along >= distance
    i = over.argmax(-1)
    before = np.take_along_axis(along, np.maximum(i - 1, 0)[..., None], -1)[..., 0]
    after = np.take_along_axis(along, i[..., None], -1)[..., 0]
    step = np.where(after > before, (distance - before) / np.where(after > before, after - before, 1), 1)
    return np.where(over.any(-1), np.where(i == 0, 0, i - 1 + step), HOURS + 1.0)


def along(paths, degrees):
    """Km travelled toward a compass bearing: (..., 2, 73) to (..., 73)."""
    a = np.radians(degrees)
    unit = np.stack(np.broadcast_arrays(np.cos(a), np.sin(a)), -1)
    if unit.ndim == 1:
        return np.einsum("...ct,c->...t", paths, unit)
    return np.einsum("n...ct,nc->n...t", paths, unit)


def turn(series, degrees):
    """Km north and east (..., 2, t) as km along a bearing and to the right of it: (n, ..., 2, t) for n bearings."""
    a = np.radians(np.asarray(degrees, float))
    c, s = np.cos(a), np.sin(a)
    spin = np.stack([np.stack([c, s], -1), np.stack([-s, c], -1)], -2)
    return (
        np.einsum("ij,...jt->...it", spin, series) if spin.ndim == 2 else np.einsum("nij,n...jt->n...it", spin, series)
    )
