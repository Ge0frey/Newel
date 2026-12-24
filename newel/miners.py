"""The four miners that Newel's team runs. Two of them cheat on purpose, to show that it earns nothing."""

import numpy as np

from . import forecast
from .clock import hours
from .paths import PATHS, even_fan, fan

MINERS = {
    "good": {
        "name": "Good",
        "strategy": "Corrects the free ocean model with the buoy’s last 24 hours.",
        "cheat": False,
    },
    "simple": {
        "name": "Simple",
        "strategy": "Makes the same correction from only 6 hours.",
        "cheat": False,
    },
    "copier": {
        "name": "Copier",
        "strategy": "Hands in the free ocean model unchanged.",
        "cheat": True,
    },
    "gambler": {
        "name": "Gambler",
        "strategy": "Hands in one path twenty times.",
        "cheat": True,
    },
}

STEP = 3  # hours between the points of an incident forecast


def round_paths(who, lines, spread_km, public, own):
    """(n, 20, 2, 73) km for the buoys of a round. `lines` come from forecast.outlook; a buoy without ocean data stays
    where it is. The copier uses the round's public random numbers, so its file equals the free model exactly."""
    name = {"good": "good", "simple": "seen6", "copier": "free", "gambler": "good"}[who]
    line = np.where(np.isfinite(lines[name]).all((1, 2), keepdims=True), lines[name], 0)
    return fan(line, 0 if who == "gambler" else spread_km[name], public if who == "copier" else own)


def middle_lines(sightings):
    """What can be known from an incident's sightings: {name: line (2, 73)}, and the time of the newest one."""
    from .answer import basis_of

    newest, earlier = basis_of(sightings)
    t0 = hours(newest["at"])
    start = np.array([[newest["lat"], newest["lon"]]])
    lines = {"free": forecast.free(start, t0)}
    if earlier:
        gap = t0 - hours(earlier["at"])
        before = np.array([[earlier["lat"], earlier["lon"]]])
        seen, modelled = forecast.speed(before, start, gap), forecast.model_speed(before, t0)
        lines["drift"] = forecast.straight(seen)
        lines["good"] = forecast.corrected(start, t0, seen, modelled)
        lines["nudged"] = forecast.nudged(lines["free"], seen, modelled)
    return {n: line[0] for n, line in lines.items()}, t0


def incident_paths(who, lines, spread_km):
    """(20, 2, 73) km for one object. With a single sighting nobody can correct the model, only follow it. Nothing here
    is drawn at random: whoever asks the same question again gets the same answer."""
    name = {"good": "good", "simple": "nudged", "copier": "free", "gambler": "good"}[who]
    if name not in lines:
        name = "free"
    spread = 0 if who == "gambler" else spread_km[{"good": "good", "nudged": "seen6", "free": "free"}[name]]
    return even_fan(lines[name], spread, list(MINERS).index(who) * np.pi / (2 * PATHS))
