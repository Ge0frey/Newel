"""The method on archived data: 400 real buoys on eight dates, with archived currents.

It reproduces each strategy's gain, and it is where the spreads and safety margins come from. Everything judged on
one date is tuned on the other seven.
"""

from pathlib import Path

import numpy as np

from .geo import to_km
from .paths import H
from .score import gain, losses, path_loss

ARCHIVE = Path(__file__).resolve().parent.parent / "data" / "archive" / "paths.npz"
DATES = ("2026-09-26", "2026-10-07", "2026-10-18", "2026-10-29", "2026-11-09", "2026-11-20", "2026-12-01", "2026-12-12")
SPREADS = np.arange(2, 41, 2.0)
HELD = 0.9


class Archive:
    """truth (n, 2, 73), past (n, 2, 25) and the forecasters' middle lines, in km from where each buoy started."""

    def __init__(self, path=ARCHIVE):
        z = np.load(path)
        truth, past, date, start, free, full = [], [], [], [], [], []
        for w in range(len(DATES)):
            la, lo = z[f"la{w}"], z[f"lo{w}"]
            la0, lo0 = la[:, 24:25], lo[:, 24:25]
            track = np.stack(to_km(la, lo, la0, lo0), 1)
            daily = [np.stack(to_km(z[f"{k}{w}"][:, :, 0], z[f"{k}{w}"][:, :, 1], la0, lo0), 1) for k in ("mod", "cor")]
            ok = np.isfinite(daily[0]).all((1, 2)) & np.isfinite(daily[1]).all((1, 2))
            truth.append(track[ok][:, :, 24:])
            past.append(track[ok][:, :, :25])
            date.append(np.full(ok.sum(), w))
            start.append(np.concatenate([la0, lo0], 1)[ok])
            free.append(hourly_line(daily[0][ok]))
            full.append(hourly_line(daily[1][ok]))
        self.truth, self.past, self.date, self.start = (np.concatenate(x) for x in (truth, past, date, start))
        free, full = np.concatenate(free), np.concatenate(full)
        self.drift = -self.past[:, :, 0] / 24
        # The correction was half of yesterday's error, so the model's own speed yesterday can be recovered from it.
        yesterday = self.drift - 2 * (full[:, :, 24] - free[:, :, 24]) / 24
        self.centre = {
            "still": np.zeros_like(free),
            "drift": self.drift[:, :, None] * H,
            "free": free,
            "good": full,
        }
        for g in (6, 12):
            seen = -self.past[:, :, 24 - g] / g
            self.centre[f"seen{g}"] = free + (0.5 * (seen - yesterday))[:, :, None] * H


def hourly_line(daily):
    """Straight between the daily positions: (n, 2, 4) to (n, 2, 73)."""
    out = np.empty((*daily.shape[:2], len(H)))
    for i in range(3):
        step = np.arange(25) / 24
        out[:, :, 24 * i : 24 * i + 25] = daily[:, :, i, None] * (1 - step) + daily[:, :, i + 1, None] * step
    return out


def best_spread(centre, truth, groups, rng):
    """The spread with the lowest path score, for each date from the other dates, and overall."""
    z = rng.normal(size=(len(truth), 10, 2))
    z = np.concatenate([z, -z], 1)[:, :, :, None] * (H / 24) ** 0.8
    table = np.stack([path_loss(centre[:, None] + s * z, truth) for s in SPREADS])
    each = np.array([SPREADS[table[:, groups != w].mean(1).argmin()] for w in range(len(DATES))])
    return each[groups], float(SPREADS[table.mean(1).argmin()])


def gains(archive, seed=5):
    """{strategy: (paths, promise, both)} over the free model, spreads tuned on the other dates."""
    a, rng = archive, np.random.default_rng(seed)
    z = rng.normal(size=(len(a.truth), 10, 2))
    z = np.concatenate([z, -z], 1)[:, :, :, None] * (H / 24) ** 0.8
    spread = {k: best_spread(c, a.truth, a.date, np.random.default_rng(seed))[0] for k, c in a.centre.items()}

    def cloud(centre, s):
        return centre[:, None] + z * np.reshape(s, (-1, 1, 1, 1))

    free = losses(cloud(a.centre["free"], spread["free"]), a.truth)
    out = {k: gain(losses(cloud(c, spread[k]), a.truth), free) for k, c in a.centre.items()}
    good, s = a.centre["good"], spread["good"]
    for name, paths in {
        "overstates movement 15%": cloud(good * 1.15, s),
        "understates movement 15%": cloud(good * 0.85, s),
        "half the honest spread": cloud(good, s * 0.5),
        "double the honest spread": cloud(good, s * 2),
        "one path, no spread": cloud(good, s * 0 + 0.01),
    }.items():
        out[name] = gain(losses(paths, a.truth), free)
    return out


def main():
    a = Archive()
    print(f"{len(a.truth)} buoys, {len(DATES)} dates. Gain over the free model:")
    for name, (p, q, both) in gains(a).items():
        print(f"  {name:26s} paths {100 * p:+6.1f}%  promise {100 * q:+6.1f}%  both {100 * both:+6.1f}%")


if __name__ == "__main__":
    main()
