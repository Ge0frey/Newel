"""Writes public/archive.json: eight past days that the site replays, clearly labelled as archived.

    python -m newel.archive

Real buoys, archived currents. Every day is judged with spreads, margins and limits tuned on the other seven, so no
day has seen its own answers. Nothing here was sealed or put on the chain.
"""

import json
from pathlib import Path

import numpy as np

from .backtest import DATES, Archive, best_spread
from .calibrate import MIX, SEEDS, WIDEN, promised, smallest_margin
from .miners import MINERS
from .paths import GROWTH, HOURS, PATHS, along, first_crossing, turn
from .promise import disagreement, weighted_hour, widen
from .score import DISTANCES, gain, losses, pay, weights

OUT = Path(__file__).resolve().parent.parent / "public" / "archive.json"
FIRST = OUT.parent.parent / "src" / "data" / "shown.json"  # comes with the page, before anything loads
SHOWN = (1, 48, 25)  # the home page opens on this day, buoy and distance
SENDS = {"good": ("good", 1), "simple": ("seen6", 1), "copier": ("free", 1), "gambler": ("good", 0)}  # line, spread
NAMES = {"good": "good", "seen6": "simple"}


def state(promise, arrived):
    return "never" if arrived > HOURS else "kept" if arrived >= promise else "broken"


def tidy(values, digits=1):
    return np.round(np.asarray(values, float), digits).tolist()


def held_with_one(a, spread, heading, d, arrived, quick):
    """[kept, arrivals] for promises that rest on a single sighting, each day judged on the other seven."""
    table = np.stack([promised(a.centre, spread, MIX["one"], heading, d, s) for s in range(SEEDS)], 1)
    came = arrived <= HOURS
    kept = np.zeros(len(came), bool)
    for w in range(len(DATES)):
        on = a.date == w
        kept[on] = arrived[on] >= table[smallest_margin(table, arrived, came & ~on)][0][on]
    return [int((kept & came & ~quick).sum()), int((came & ~quick).sum())]


def build():
    """(everything the site replays, the part that comes with the home page)"""
    a = Archive()
    heading = np.degrees(np.arctan2(a.drift[:, 1], a.drift[:, 0])) % 360
    ahead = along(a.truth, heading)
    track = turn(a.truth, heading)
    spread = {n: best_spread(c, a.truth, a.date, np.random.default_rng(1))[0] for n, c in a.centre.items()}
    apart = disagreement([a.centre[n][:, :, HOURS] for n in ("drift", "free", "good")])
    limit = np.array([np.quantile(apart[a.date != w], 0.8) for w in range(len(DATES))])[a.date]
    silent = apart > limit

    mix = MIX["24"]
    margin, arrived = {}, {}
    held = {"one": {}, "two": {}}
    fast = np.linalg.norm(a.centre["free"][:, :, HOURS], axis=1)
    quick = fast > np.array([np.quantile(fast[a.date != w], 0.8) for w in range(len(DATES))])[a.date]
    for d in DISTANCES:
        arrived[d] = first_crossing(ahead, d)
        held["one"][str(d)] = held_with_one(a, spread, heading, d, arrived[d], quick)
        table = np.stack([promised(a.centre, spread, mix, heading, d, s) for s in range(SEEDS)], 1)
        reached = arrived[d] <= HOURS
        margin[d] = [
            float(WIDEN[smallest_margin(table, arrived[d], reached & (a.date != w))]) for w in range(len(DATES))
        ]

    rng = np.random.default_rng(2026)
    offsets = {n: rng.normal(size=(len(a.truth), PATHS // 2, 2)) for n in a.centre}  # north, east

    def paths(i, line, wide=1):
        z = offsets[line][i]
        z = np.concatenate([z, -z]) * spread[line][i] * wide
        return a.centre[line][i][None] + z[:, :, None] * GROWTH

    def fan(i, line, weight, wide=1):
        turned = turn(np.stack([a.centre[line][i], np.pad(offsets[line][i].T, ((0, 0), (0, HOURS - 9)))]), heading[i])
        middle, z = turned[0][:, ::24], turned[1][:, : PATHS // 2]
        return {
            "who": NAMES.get(line, line),
            "weight": weight,
            "middle": tidy(middle),
            "offsets": tidy(z, 2),
            "spread": float(spread[line][i]) * wide,
        }

    share = np.concatenate([np.full(PATHS, w / PATHS) for w in mix.values()])
    buoys = []
    for i in range(len(a.truth)):
        both = np.concatenate([paths(i, n) for n in mix])
        given = {}
        for d in DISTANCES:
            k = margin[d][a.date[i]]
            hour = min(weighted_hour(first_crossing(along(widen(both, share, k), heading[i]), d), share), float(HOURS))
            came = float(arrived[d][i])
            given[str(d)] = {
                "state": "silent" if silent[i] else state(hour, came),
                "promised": None if silent[i] else round(hour, 3),
                "crossed": round(came, 3) if came <= HOURS else None,
                "widen": k,
            }
        lat, lon = a.start[i]
        buoys.append(
            {
                "id": f"{i - int(np.argmax(a.date == a.date[i])) + 1:02d}",
                "lat": round(float(lat), 3),
                "lon": round(float(lon), 3),
                "bearing": round(float(heading[i])),
                "track": tidy(track[i]),
                "promises": given,
                "fans": [fan(i, n, w) for n, w in mix.items()],
            }
        )

    everyone = {
        who: losses(np.stack([paths(i, line, wide) for i in range(len(a.truth))]), a.truth)
        for who, (line, wide) in {**SENDS, "free": ("free", 1)}.items()
    }
    scores = {}
    for who in SENDS:
        scores[who] = []
        for w in range(len(DATES)):
            on = a.date == w
            scores[who].append(gain([x[on] for x in everyone[who]], [x[on] for x in everyone["free"]]))
    pays = {who: pay([g[2] for g in s]) for who, s in scores.items()}
    shares = weights(pays, "owner")

    day, number, km = SHOWN
    star = int(np.flatnonzero(a.date == day)[number])
    cards = []
    for who, (line, wide) in SENDS.items():
        hour = float(np.sort(first_crossing(along(paths(star, line, wide), heading[star]), km))[1])
        cards.append(
            {
                **MINERS[who],
                "hotkey": None,
                "share": round(shares.get(who, 0), 4),
                "gains": [round(g[2], 4) + 0 for g in scores[who]],
                "sample": {"fans": [fan(star, line, 1, wide)], "promised": round(min(hour, HOURS), 3)},
            }
        )
    rounds = [
        {
            "id": date,
            "state": "archived",
            "start": f"{date}T00:00Z",
            "margin_version": "tuned on the other seven days",
            "miners": [
                {
                    "hotkey": "",
                    "name": MINERS[who]["name"],
                    "gain": round(scores[who][w][2], 4) + 0,
                    "path_gain": round(scores[who][w][0], 4) + 0,
                    "promise_gain": round(scores[who][w][1], 4) + 0,
                    "weight": round(shares.get(who, 0), 4),
                    "fingerprint": None,
                    "received": None,
                }
                for who in SENDS
            ],
            "buoys": [b for b, at in zip(buoys, a.date, strict=True) if at == w],
        }
        for w, date in enumerate(DATES)
    ]
    shown = {"round": DATES[day], "buoy": buoys[star]["id"], "km": km}
    for d in DISTANCES:
        states = [b["promises"][str(d)]["state"] for b in buoys]
        held["two"][str(d)] = [states.count("kept"), states.count("kept") + states.count("broken")]
    first = {"round": {**rounds[day], "buoys": [buoys[star]]}, "miners": cards}
    return {"rounds": rounds, "shown": shown, "miners": cards, "held": held}, first


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def main():
    archive, first = build()
    FIRST.write_text(compact(first) + "\n")
    OUT.write_text(compact(archive))
    buoys = [b for r in archive["rounds"] for b in r["buoys"]]
    for d in DISTANCES:
        states = [b["promises"][str(d)]["state"] for b in buoys]
        kept, came = archive["held"]["two"][str(d)]
        print(
            f"{d} km: {kept} of {came} arrivals after the promise ({100 * kept / came:.0f}%), "
            f"{states.count('never')} never arrived, {states.count('silent')} silent"
        )
    for card in archive["miners"]:
        print(f"{card['name']:8s} share {card['share']:.3f}, gains {[round(100 * g, 1) for g in card['gains']]}")
    print("one sighting:", archive["held"]["one"], f"\n{OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
