"""An officer's question, answered: until when, or why not."""

import numpy as np

from .clock import hours, iso, now
from .geo import bearing, to_km
from .miners import STEP, incident_paths, middle_lines
from .paths import HOURS, PATHS, H, turn
from .promise import FARTHEST_KM, disagreement, load_margins, margin, promise, refusal, widen

EARLIER_H = (6, 24)


def basis_of(sightings):
    """(newest, earlier): the answer rests on the newest sighting, and on the oldest one 6 to 24 hours before it."""
    ordered = sorted(sightings, key=lambda s: hours(s["at"]))
    newest = ordered[-1]
    fit = [s for s in ordered[:-1] if EARLIER_H[0] <= hours(newest["at"]) - hours(s["at"]) <= EARLIER_H[1]]
    return newest, fit[0] if fit else None


def forecast_rows(paths):
    """What a miner sends for an incident: its 20 paths in km, every 3 hours."""
    return {"north": np.round(paths[:, 0, ::STEP], 1).tolist(), "east": np.round(paths[:, 1, ::STEP], 1).tolist()}


def read_rows(rows):
    """The same paths, hourly: (20, 2, 73). None if they aren't what was asked for."""
    try:
        paths = np.stack([np.array(rows["north"], float), np.array(rows["east"], float)], 1)
    except (KeyError, TypeError, ValueError):
        return None
    if paths.shape != (PATHS, 2, HOURS // STEP + 1) or not np.isfinite(paths).all() or np.abs(paths).max() > 2000:
        return None
    return np.stack([[np.interp(H, H[::STEP], axis) for axis in one] for one in paths])


def answer(sightings, place, sent, shares, margins=None):
    """`sent` is {hotkey: paths (20, 2, 73)}, `shares` the miners' weights. Miners without weight don't count. When none
    is left, the answer comes from the free ocean model alone, and says so."""
    margins = margins or load_margins("m1")
    newest, earlier = basis_of(sightings)
    lines, t0 = middle_lines(sightings)
    gap = t0 - hours(earlier["at"]) if earlier else 0
    north, east = to_km(place["lat"], place["lon"], newest["lat"], newest["lon"])
    km, degrees = float(np.hypot(north, east)), float(bearing(north, east))
    counted = {k: p for k, p in sent.items() if shares.get(k, 0) > 0 and p is not None}
    out = {
        "kind": "no_data",
        "until": None,
        "at_least": False,
        "refusal": None,
        "basis": "two sightings" if earlier else "one sighting",
        "sightings": len(sightings),
        "distance_km": round(km, 1),
        "bearing": round(degrees, 1),
        "miners": len(counted),
        "source": "miners" if counted else "standard model only",
        "margin_version": margins["version"],
        "at": now().strftime("%Y-%m-%dT%H:%M:%SZ"),
        "paths": None,
    }
    if not all(np.isfinite(line).all() for line in lines.values()):
        return out
    rests_on = gap if counted else 0  # the margins for two sightings are tuned on miners that use both
    if not counted:
        rng = np.random.default_rng(round(t0 * 60))
        counted, shares = {"": incident_paths("copier", lines, margins["spread_km"], rng)}, {"": 1}
    paths = np.concatenate(list(counted.values()))
    weights = np.repeat([shares[k] for k in counted], PATHS).astype(float)
    weights /= weights.sum()
    apart = float(disagreement([lines[n][None, :, HOURS] for n in ("drift", "free", "good")])[0]) if earlier else 0
    moved = float(np.linalg.norm(lines["free"][:, HOURS]))
    why = refusal(margins, km, gap, apart, moved) or refusal(margins, km, rests_on, apart, moved)
    wide = turn(widen(paths, weights, margin(margins, rests_on, min(km, FARTHEST_KM))), degrees)[:, :, ::STEP]
    out["paths"] = {
        "step": STEP,
        "along": np.round(wide[:, 0], 1).tolist(),
        "across": np.round(wide[:, 1], 1).tolist(),
        "weights": np.round(weights, 4).tolist(),
    }
    if why:
        return {**out, "kind": "act_now", "refusal": why}
    hour = promise(paths, weights, degrees, km, rests_on, margins)
    if hour >= HOURS:
        return {**out, "kind": "not_before", "until": iso(t0 + HOURS)}
    return {**out, "kind": "deadline", "until": iso(t0 + hour), "at_least": km > FARTHEST_KM}
