"""Ocean currents from Open-Meteo's marine API (CC BY 4.0, non-commercial use). Every location counts as a call:
at most 600 a minute and 10,000 a day."""

import hashlib
import json
import os
import threading
import time
from pathlib import Path

import numpy as np

from .clock import day
from .geo import KM_PER_DEGREE, cos_deg, wrap
from .net import Unavailable, fetch_json

API = "https://marine-api.open-meteo.com/v1/marine"
BATCH = 25
PAUSE_S = 0.104  # per location, which stays under 600 a minute
_free_at = 0.0
_pace = threading.Lock()


def _cache_dir():
    d = Path(os.environ.get("NEWEL_STATE", "var")) / "currents"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _batch(positions, hour):
    global _free_at
    url = (
        f"{API}?latitude={','.join(f'{a:.3f}' for a, _ in positions)}"
        f"&longitude={','.join(f'{wrap(b):.3f}' for _, b in positions)}"
        "&hourly=ocean_current_velocity,ocean_current_direction&timeformat=unixtime"
        f"&start_date={day(hour)}&end_date={day(hour + 23)}"
    )
    kept = _cache_dir() / f"{hashlib.sha256(url.encode()).hexdigest()[:32]}.json"
    if kept.exists():
        return json.loads(kept.read_text())
    with _pace:
        time.sleep(max(0, _free_at - time.time()))
        _free_at = time.time() + PAUSE_S * len(positions)
    got = fetch_json(url)
    got = got if isinstance(got, list) else [got]
    if len(got) != len(positions):
        raise Unavailable(f"Open-Meteo answered for {len(got)} of {len(positions)} places")
    part = kept.with_suffix(f".{os.getpid()}.{threading.get_ident()}.part")
    part.write_text(json.dumps(got))
    part.replace(kept)
    return got


def mean_current(positions, hour):
    """(n, 2) km/h north and east, averaged over the 24 hours from `hour`. NaN on land or without data."""
    out = []
    for i in range(0, len(positions), BATCH):
        for place in _batch(positions[i : i + BATCH], hour):
            h = np.array(place["hourly"]["time"]) / 3600
            now = (h >= hour) & (h < hour + 24)

            def series(name, place=place, now=now):
                return np.array([np.nan if v is None else v for v in place["hourly"][name]], float)[now]

            speed, toward = series("ocean_current_velocity"), np.radians(series("ocean_current_direction"))
            out.append((np.mean(speed * np.cos(toward)), np.mean(speed * np.sin(toward))))
    return np.array(out).reshape(-1, 2)


def advect(start, hour, days, extra=0.0):
    """Carry positions with the daily mean current. (n, days + 1, 2) as lat, lon. `extra` is added to the current,
    in km/h north and east."""
    at = np.array(start, float)
    path = [at.copy()]
    for d in range(days):
        v = mean_current([tuple(p) for p in np.nan_to_num(at)], hour + 24 * d) + extra
        at = np.stack(
            [
                at[:, 0] + v[:, 0] * 24 / KM_PER_DEGREE,
                at[:, 1] + v[:, 1] * 24 / (KM_PER_DEGREE * cos_deg(at[:, 0])),
            ],
            1,
        )
        at[np.abs(at[:, 0]) > 90] = np.nan  # carried past a pole: that isn't a position
        path.append(at.copy())
    return np.stack(path, 1)
