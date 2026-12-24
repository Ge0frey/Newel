"""Where a drifting object could go: middle lines in km from its start, hour by hour for 72 hours.

`free` follows the free ocean model. The better forecasts also use how the object has moved so far: half of the
model's recent error is taken out of every hour ahead.
"""

import numpy as np

from .currents import advect, mean_current
from .geo import to_km
from .paths import H

CORRECTION = 0.5


def _line(daily, start):
    """Hourly km, straight between daily positions (n, 4, 2)."""
    km = np.stack(to_km(daily[:, :, 0], daily[:, :, 1], start[:, :1], start[:, 1:]), 1)
    days = np.arange(km.shape[2]) * 24
    return np.stack([[np.interp(H, days, axis) for axis in one] for one in km])


def speed(before, start, hours):
    """Mean km/h north and east between two sightings."""
    return np.stack(to_km(start[:, 0], start[:, 1], before[:, 0], before[:, 1]), 1) / hours


def model_speed(before, t0):
    """What the ocean model says the water did over the last day, where the object was."""
    return mean_current([tuple(p) for p in before], t0 - 24)


def free(start, t0):
    return _line(advect(start, t0, 3), start)


def corrected(start, t0, seen, modelled):
    """Follows the model again with the correction added, so the object can leave the path the model expected."""
    return _line(advect(start, t0, 3, extra=CORRECTION * (seen - modelled)), start)


def nudged(free_line, seen, modelled):
    """The free line with the correction added on top. Cheaper: no new current data."""
    return free_line + (CORRECTION * (seen - modelled))[:, :, None] * H


def straight(seen):
    """The simple guess: it keeps going as it has."""
    return seen[:, :, None] * H


def outlook(tracks, t0):
    """Middle lines for each kind of forecast, from (n, 25, 2) hourly positions up to t0."""
    start, before = tracks[:, -1], tracks[:, 0]
    seen, modelled = speed(before, start, 24), model_speed(before, t0)
    model = free(start, t0)
    lines = {"drift": straight(seen), "free": model, "good": corrected(start, t0, seen, modelled)}
    for g in (6, 12):
        lines[f"seen{g}"] = nudged(model, speed(tracks[:, 24 - g], start, g), modelled)
    return seen, lines
