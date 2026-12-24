"""Buoy positions from NOAA's OSMC feed: hourly, free, no key, two to three hours behind.

Of NOAA's copies of this feed, OSMC_flattened is the one that has the current day; OSMC_30day only gains a day after it
has ended.
"""

import collections
import csv
import hashlib
import urllib.parse

import numpy as np

from .clock import hours, iso
from .geo import to_km, wrap
from .net import fetch

FEED = "https://osmc.noaa.gov/erddap/tabledap/OSMC_flattened.csv"
MAX_LATITUDE = 70  # nearer the poles the flat map used here is too distorted
MAX_GAP_H = 4
MAX_SPEED_KMH = 12  # faster than any current: a GPS jump, or a buoy on a ship
MIN_MOVE_KM = 1  # less in 24 h means stuck or beached


def read_feed(start, end):
    """{buoy id: [[hour, lat, lon], ...]} for every drifting buoy that reported between two hours."""
    query = f'platform_code,time,latitude,longitude&time>={iso(start)}&time<={iso(end)}&platform_type="DRIFTING BUOYS"'
    text = fetch(f"{FEED}?{urllib.parse.quote(query, safe='=&')}", timeout=100).decode()
    return parse_feed(text)


def parse_feed(text):
    out = collections.defaultdict(dict)
    for i, row in enumerate(csv.reader(text.splitlines())):
        if i > 1 and "NaN" not in row:  # two header lines: names, then units
            out[row[0]].setdefault(hours(row[1]), (float(row[2]), float(row[3])))
    return {k: np.array(sorted((t, *at) for t, at in v.items())) for k, v in out.items()}


def hourly(reports, t0, first, last):
    """(hours, 2) positions at each hour first..last from t0, or None where the reports don't cover them. Only reports
    near that window count: some buoys have a wrong clock and report from the future."""
    t = reports[:, 0] - t0
    near = (t >= first - MAX_GAP_H) & (t <= last + MAX_GAP_H)
    t, lat, lon = t[near], reports[near, 1], reports[near, 2]
    if len(t) < 2 or t[0] > first or t[-1] < last - 1 or np.diff(t).max() > MAX_GAP_H:
        return None
    grid = np.arange(first, last + 1)
    lat, lon = np.interp(grid, t, lat), np.interp(grid, t, np.degrees(np.unwrap(np.radians(lon))))
    north, east = to_km(lat, lon, lat[0], lon[0])
    if np.hypot(np.diff(north), np.diff(east)).max() > MAX_SPEED_KMH:
        return None
    return np.stack([lat, wrap(lon)], 1)


def reporting(feed, t0):
    """{id: hourly positions for the 24 h up to t0} for every buoy fit to be drawn."""
    out = {}
    for buoy, reports in feed.items():
        track = hourly(reports, t0, -24, 0)
        if track is None or abs(track[-1, 0]) > MAX_LATITUDE:
            continue
        north, east = to_km(*track[-1], *track[0])
        if np.hypot(north, east) >= MIN_MOVE_KM:
            out[buoy] = track
    return out


def draw(ids, seed, count):
    """The buoys of a round. Each id is ranked by a hash with the public random number, so a buoy that reports
    late changes at most one place in the draw."""
    return sorted(sorted(ids), key=lambda b: hashlib.sha256(f"{seed}:{b}".encode()).digest())[:count]
