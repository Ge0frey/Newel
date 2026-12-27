"""The seven-day trial: promises sealed before the buoys move, graded three days later.

    python -m newel.trial seal     draws 100 buoys, forecasts them and writes data/trial/<start>.json with its SHA-256
    python -m newel.trial grade    grades every sealed day whose 72 hours are over

GitHub runs both once a day: .github/workflows/trial.yml. A day is the date on which its buoys start, and only the first
set sealed for a day counts.

The rule was fixed before the first result. The promises pass if, for lines straight ahead at 15, 25 and 40 km:
  1. at least 85% of real arrivals came after the promised time, over all days together, and
  2. they were longer than the simple guess ("it keeps going as it has") on at least five of seven days.
Both count only buoys for which a promise was given.
"""

import datetime as dt
import hashlib
import json
import os
import sys
from pathlib import Path

import numpy as np

from . import beacon, forecast
from .buoys import draw, hourly, read_feed, reporting
from .clock import hours, iso, now
from .geo import bearing, to_km
from .paths import HOURS, along, fan, first_crossing
from .promise import disagreement, load_margins, promise, weighted_hour
from .score import DISTANCES

FOLDER = Path(os.environ.get("NEWEL_TRIAL") or Path(__file__).resolve().parent.parent / "data" / "trial")
SUMS = FOLDER / "SHA256SUMS"
BUOYS = 100
MIX = {"24": {"good": 0.6, "seen6": 0.4}, "12": {"seen12": 1.0}, "6": {"seen6": 1.0}, "one": {"free": 1.0}}
MIN_HELD, MIN_LONGER = 0.85, 5


def promises(seen, lines, margins, seed):
    """[{basis: {km: hours}}] for the line straight ahead of each buoy, plus the simple guess."""
    rng = np.random.default_rng(seed)
    fans = {n: fan(line, margins["spread_km"][n], rng) for n, line in lines.items()}
    out = []
    for i, ahead in enumerate(bearing(seen[:, 0], seen[:, 1])):
        one = {}
        for name, mix in MIX.items():
            paths = np.concatenate([fans[n][i] for n in mix])
            weights = np.concatenate([np.full(20, w / 20) for w in mix.values()])
            sighted = 0 if name == "one" else int(name)
            one[name] = {str(d): round(promise(paths, weights, ahead, d, sighted, margins), 3) for d in DISTANCES}
        paths = fans["drift"][i]
        middle = paths.mean(0)
        one["guess"] = {}
        for d in DISTANCES:
            wide = middle + margins["guess"][str(d)] * (paths - middle)
            one["guess"][str(d)] = round(
                min(weighted_hour(first_crossing(along(wide, ahead), d), np.ones(20)), HOURS), 3
            )
        out.append(one)
    return out


def seal():
    made = now()
    t0 = int(made.timestamp() // 3600) - 2
    number = beacon.number_at(made - dt.timedelta(seconds=30))
    random = beacon.value(number)
    fit = reporting(read_feed(t0 - 28, t0 + 2), t0)
    ids = draw(fit, random, BUOYS)
    tracks = np.array([fit[b] for b in ids])
    margins = load_margins("m1")
    seen, lines = forecast.outlook(tracks, t0)
    ok = np.all([np.isfinite(line).all((1, 2)) for line in lines.values()], 0)  # no ocean data: near land or ice
    ids, tracks, seen = [b for b, k in zip(ids, ok, strict=True) if k], tracks[ok], seen[ok]
    lines = {n: line[ok] for n, line in lines.items()}
    apart = disagreement([lines[n][:, :, HOURS] for n in ("drift", "free", "good")])
    moved = np.linalg.norm(lines["free"][:, :, HOURS], axis=1)
    given = promises(seen, lines, margins, int(random[:16], 16))
    record = {
        "start": iso(t0),
        "sealed": now().strftime("%Y-%m-%dT%H:%M:%SZ"),
        "beacon": number,
        "random": random,
        "margins": margins,
        "reporting": len(fit),
        "drawn": BUOYS,
        "buoys": [
            {
                "id": b,
                "past": np.round(tracks[i], 4).tolist(),
                "middle_km": {n: np.round(line[i][:, ::24], 2).tolist() for n, line in lines.items()},
                "apart_km": round(float(apart[i]), 2),
                "model_km": round(float(moved[i]), 2),
                "promises_h": given[i],
            }
            for i, b in enumerate(ids)
        ],
    }
    FOLDER.mkdir(parents=True, exist_ok=True)
    out = FOLDER / f"{iso(t0)[:13]}.json"
    body = json.dumps(record, separators=(",", ":")).encode()
    with out.open("xb") as f:  # a sealed day is never overwritten
        f.write(body)
    digest = hashlib.sha256(body).hexdigest()
    with SUMS.open("a") as f:
        f.write(f"{digest}  {out.name}\n")
    print(f"sealed {out.name}: {len(ids)} of {BUOYS} drawn buoys, {len(fit)} reporting\nsha256 {digest}")
    print(f"can be graded after {iso(t0 + 75)}")


def grade_day(path):
    """[(basis, km, promised, arrived, silent)] for every buoy that reported throughout."""
    record = json.loads(path.read_text())
    t0 = round(hours(record["start"]))
    feed = read_feed(t0 - 4, t0 + 76)
    rows, lost = [], 0
    for b in record["buoys"]:
        track = hourly(feed[b["id"]], t0, 0, HOURS) if b["id"] in feed else None
        if track is None:
            lost += 1
            continue
        past = np.array(b["past"])
        ahead = bearing(*to_km(past[-1, 0], past[-1, 1], past[0, 0], past[0, 1]))
        truth = np.stack(to_km(track[:, 0], track[:, 1], past[-1, 0], past[-1, 1]))
        margins = record["margins"]
        silent = {"one": b["model_km"] > margins["silent_fast_km"], "two": b["apart_km"] > margins["silent_apart_km"]}
        for name, table in b["promises_h"].items():
            for d in DISTANCES:
                arrived = float(first_crossing(along(truth, ahead), d))
                rows.append((name, d, table[str(d)], arrived, silent["one" if name == "one" else "two"]))
    return rows, lost


def grade():
    sums = dict(reversed(line.split()) for line in SUMS.read_text().splitlines())
    held, came, longer, days, first = 0, 0, 0, 0, {}
    for name, digest in sorted(sums.items()):
        path = FOLDER / name
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise SystemExit(f"{name} was changed after it was sealed")
        if first.setdefault(name[:10], name) != name:
            print(f"{name}: a second set for {name[:10]}, so it doesn't count")
            continue
        t0 = round(hours(json.loads(path.read_text())["start"]))
        if now().timestamp() / 3600 < t0 + 75:
            print(f"{name}: still drifting, can be graded after {iso(t0 + 75)}")
            continue
        rows, lost = grade_day(path)
        print(f"{name}: {lost} buoys stopped reporting")
        mean = {}
        for basis in (*MIX, "guess"):
            use = [r for r in rows if r[0] == basis and not r[4]]
            real = [r for r in use if r[3] <= HOURS]
            kept = sum(r[3] >= r[2] for r in real)
            mean[basis] = np.mean([r[2] for r in use])
            print(f"  {basis:5s} promise {mean[basis]:5.1f} h | {kept} of {len(real)} real arrivals after it")
            if basis == "24":
                held, came = held + kept, came + len(real)
        days += 1
        longer += mean["24"] > mean["guess"]
    if days:
        print(
            f"so far: {held} of {came} held ({100 * held / came:.0f}%, needs {100 * MIN_HELD:.0f}%), "
            f"longer than the simple guess on {longer} of {days} days (needs {MIN_LONGER} of 7)"
        )


if __name__ == "__main__":
    {"seal": seal, "grade": grade}[sys.argv[1] if len(sys.argv) > 1 else "grade"]()
