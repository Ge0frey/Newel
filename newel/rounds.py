"""One round as plain arithmetic: what is asked, what the free model says, what was promised and what it was worth.

Nothing here talks to a server, so the validator and anyone who checks it run the very same code.
"""

import hashlib
import json

import numpy as np

from . import forecast
from .buoys import draw, hourly
from .clock import day, hours, iso
from .geo import bearing, to_km
from .paths import HOURS, PATHS, along, fan, first_crossing, turn
from .promise import disagreement, margin, promise, refusal
from .score import DISTANCES, crowds, gain, losses

BUOYS = 50
OPENS_H, CLOSES_H, GRADED_H = 2, 3, 75  # hours after the start: the buoy feed runs two to three hours behind
PAST_H = 24
DRAWN_SETS = 3  # the pages draw at most this many miners' paths per buoy, which keeps a round under D1's 2 MB


def question(t0, opens, closes, number, random, fit):
    """What every miner is asked. `fit` holds the last day of every buoy that could be drawn."""
    return {
        "id": day(t0),
        "start": iso(t0),
        "opens": iso(opens),
        "closes": iso(closes),
        "beacon": number,
        "random": random,
        "reporting": sorted(fit),
        "buoys": [{"id": b, "past": np.round(fit[b], 4).tolist()} for b in draw(fit, random, BUOYS)],
    }


def digest(asked):
    return hashlib.sha256(json.dumps(asked, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def ids(asked):
    return [b["id"] for b in asked["buoys"]]


def tracks(asked):
    """(n, 25, 2) hourly positions up to the start."""
    return np.array([b["past"] for b in asked["buoys"]], float)


def public_rng(asked):
    return np.random.default_rng(int(asked["random"][:16], 16))


def baseline(asked, margins):
    """The free ocean model's paths, and the numbers that decide where Newel stays silent. The validator locks both
    before the round closes, so it can't choose them after seeing the forecasts."""
    past = tracks(asked)
    _, lines = forecast.outlook(past, round(hours(asked["start"])))
    known = np.all([np.isfinite(line).all((1, 2)) for line in lines.values()], 0)
    lines = {n: np.where(known[:, None, None], line, 0) for n, line in lines.items()}
    apart = disagreement([lines[n][:, :, HOURS] for n in ("drift", "free", "good")])
    about = {
        "question": digest(asked),
        "margins": margins["version"],
        "apart_km": np.round(apart, 2).tolist(),
        "model_km": np.round(np.linalg.norm(lines["free"][:, :, HOURS], axis=1), 2).tolist(),
        "no_ocean": [b for b, k in zip(ids(asked), known, strict=True) if not k],
    }
    return fan(lines["free"], margins["spread_km"]["free"], public_rng(asked)), about


def where_they_went(asked, feed):
    """{buoy: (73, 2) hourly positions} for the buoys that reported for all 72 hours."""
    t0 = round(hours(asked["start"]))
    found = {b: hourly(feed[b], t0, 0, HOURS) for b in ids(asked) if b in feed}
    return {b: track for b, track in found.items() if track is not None}


def drift_km(asked, went):
    """{buoy: (2, 73) km} from where each buoy started."""
    start = {b["id"]: b["past"][-1] for b in asked["buoys"]}
    return {b: np.stack(to_km(track[:, 0], track[:, 1], *start[b])) for b, track in went.items()}


def scores(asked, about, free, files, went):
    """{hotkey: (paths, promise, both, crowd)}: each one's gain over the free model, and how many near-copies share the
    payment for it. A buoy that a file leaves out counts as "stays where it is". Buoys that stopped reporting, or that
    have no ocean data, count for nobody."""
    truth = drift_km(asked, went)
    use = [i for i, b in enumerate(ids(asked)) if b in truth and b not in about["no_ocean"]]
    if not use:
        return {}
    names = [ids(asked)[i] for i in use]
    real = np.stack([truth[b] for b in names])
    par = losses(np.asarray(free)[use], real)
    still = np.zeros((PATHS, 2, HOURS + 1))
    whole = {k: np.stack([f.get(b, still) for b in names]) for k, f in files.items()}
    got = {k: gain(losses(f, real), par) for k, f in whole.items()}
    crowd = crowds(whole, {k: g[2] for k, g in got.items()})
    return {k: (*g, crowd[k]) for k, g in got.items()}


def promises(asked, about, free, files, shares, margins, went=None):
    """The record of each buoy: its paths, the promise for each distance and, once it has drifted, what happened.

    Every line lies straight ahead of the buoy, the hard case. The miners' paths are mixed by the weights they had when
    the round closed. Without any, the free model speaks alone, with the wider margins tuned for it."""
    past = tracks(asked)
    seen = forecast.speed(past[:, 0], past[:, -1], PAST_H)
    truth = drift_km(asked, went) if went is not None else {}
    out = []
    for i, name in enumerate(ids(asked)):
        ahead = float(bearing(*seen[i]))
        counted = {k: f[name] for k, f in files.items() if shares.get(k, 0) > 0 and name in f}
        sighted = PAST_H if counted else 0
        sets = counted or {"": free[i]}
        paths = np.concatenate(list(sets.values()))
        weights = np.repeat([shares.get(k, 1) for k in sets], PATHS).astype(float)
        weights /= weights.sum()
        apart, moved = about["apart_km"][i], about["model_km"][i]
        silent = refusal(margins, DISTANCES[-1], PAST_H, apart, moved) or refusal(
            margins, DISTANCES[-1], sighted, apart, moved
        )
        real = along(truth[name], ahead) if name in truth else None
        given = {}
        for d in DISTANCES:
            one = {"state": "waiting", "promised": None, "crossed": None, "widen": margin(margins, sighted, d)}
            if name in about["no_ocean"] or (went is not None and real is None):
                one["state"] = "ungraded"
            else:
                hour = promise(paths, weights, ahead, d, sighted, margins)
                came = None if real is None else float(first_crossing(real, d))
                if silent:
                    one["state"] = "silent"
                elif came is not None:
                    one["state"] = "never" if came > HOURS else "kept" if came >= hour else "broken"
                one["promised"] = None if silent else round(hour, 3)
                one["crossed"] = None if came is None or came > HOURS else round(came, 3)
            given[str(d)] = one
        drawn = sorted(sets, key=lambda k: -shares.get(k, 1))[:DRAWN_SETS]
        shown = turn(np.concatenate([sets[k] for k in drawn]), ahead)[:, :, ::3]
        share = np.repeat([shares.get(k, 1) for k in drawn], PATHS).astype(float)
        out.append(
            {
                "id": name,
                "lat": round(past[i, -1, 0], 3),
                "lon": round(past[i, -1, 1], 3),
                "bearing": round(ahead, 1),
                "track": np.round(turn(truth[name], ahead), 1).tolist() if name in truth else None,
                "positions": np.round(went[name], 4).tolist() if name in truth else None,
                "promises": given,
                "paths": {
                    "step": 3,
                    "along": np.round(shown[:, 0], 1).tolist(),
                    "across": np.round(shown[:, 1], 1).tolist(),
                    "weights": np.round(share / share.sum(), 5).tolist(),
                },
            }
        )
    return out
