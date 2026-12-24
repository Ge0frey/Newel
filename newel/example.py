"""Writes shared/example.json: one incident with its answer, saved so that the site can show it when no miner is there.

    python -m newel.example

The object is invented. The currents, the forecasts and the answer are what the four miners' code really gave for that
place and time. On the site its clock stands still, and it is labelled as a replay.
"""

import json
from pathlib import Path

import numpy as np

from .answer import answer
from .clock import iso, now
from .miners import incident_paths, middle_lines
from .promise import load_margins

OUT = Path(__file__).resolve().parent.parent / "shared" / "example.json"
SEEN = {"lat": 13.17, "lon": -59.19}
PLACE = {"lat": 13.17, "lon": -59.42, "label": "Example shore"}
SHARES = {"good": 0.66, "simple": 0.34}  # what the two paying miners earn on the archived days


def main():
    t0 = int(now().timestamp() // 3600) - 1
    sightings = [{**SEEN, "at": iso(t0)}]
    lines, _ = middle_lines(sightings)
    rng = np.random.default_rng(t0)
    sent = {who: incident_paths(who, lines, load_margins("m1")["spread_km"], rng) for who in SHARES}
    given = answer(sightings, PLACE, sent, SHARES)
    asked = iso(t0 + 1 + 10 / 60)
    saved = {"clock": asked, "sightings": sightings, "place": PLACE, "answers": [{**given, "at": asked}]}
    OUT.write_text(json.dumps(saved, separators=(",", ":")) + "\n")
    print({k: v for k, v in given.items() if k != "paths"}, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
