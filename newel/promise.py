"""Rule 2: the deadline shown.

The line runs through the place, square to the direction from the object. The miners' paths are mixed by their
weights and widened by a margin frozen in advance, and the promise is the hour by which one path in ten has crossed.
"""

import json
from importlib.resources import files

import numpy as np

from .paths import HOURS, along, first_crossing
from .score import DISTANCES, RISK

NEAREST_KM, FARTHEST_KM = DISTANCES[0], DISTANCES[-1]


def load_margins(version="m1"):
    return json.loads((files("newel") / "margins" / f"{version}.json").read_text())


def basis(sighted_hours):
    """Which margins apply: how far apart the two sightings are, or "one" with a single sighting."""
    if not sighted_hours:
        return "one"
    return "24" if sighted_hours >= 23.5 else "12" if sighted_hours >= 12 else "6"


def widen(paths, weights, k):
    """Stretch a weighted set of paths (m, 2, 73) around its own middle."""
    middle = np.average(paths, axis=0, weights=weights)
    return middle + k * (paths - middle)


def weighted_hour(crossings, weights, share=RISK):
    """First hour by which paths holding `share` of the weight have crossed."""
    order = np.argsort(crossings)
    total = np.cumsum(np.asarray(weights, float)[order]) / np.sum(weights)
    return float(crossings[order][np.searchsorted(total, share - 1e-9)])


def margin(margins, sighted_hours, distance):
    table = margins["spread"][basis(sighted_hours)]
    return float(np.interp(distance, DISTANCES, [table[str(d)] for d in DISTANCES]))


def disagreement(ends):
    """How far apart several forecasts end: root mean square km from their middle, for ends (f, ..., 2)."""
    ends = np.asarray(ends, float)
    return np.sqrt(((ends - ends.mean(0)) ** 2).sum(-1).mean(0))


def refusal(margins, distance, sighted_hours, apart_km, model_km):
    """Why no time can be promised, or None. `apart_km` is how far apart the reference forecasts end after 72 h;
    `model_km` is how far the free model carries the object in that time."""
    if distance < NEAREST_KM:
        return {"reason": "near", "km": round(distance, 1)}
    if sighted_hours and apart_km > margins["silent_apart_km"]:
        return {"reason": "disagree", "km": round(float(apart_km))}
    if not sighted_hours and model_km > margins["silent_fast_km"]:
        return {"reason": "fast", "km": round(float(model_km))}
    return None


def promise(paths, weights, degrees, distance, sighted_hours, margins):
    """Hours until the deadline. Beyond 40 km it is the hour of the 40 km line, which must be crossed first.
    72 means nothing is expected within the forecast."""
    d = min(distance, FARTHEST_KM)
    wide = widen(paths, weights, margin(margins, sighted_hours, d))
    return min(weighted_hour(first_crossing(along(wide, degrees), d), weights), float(HOURS))
