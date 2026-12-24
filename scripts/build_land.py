"""Cuts Natural Earth's 1:10m coast into 10 degree squares, so that a page loads only the coast it shows.

    python scripts/build_land.py <folder with the ne_*.geojson files>

Natural Earth 5.1.2 is in the public domain: https://www.naturalearthdata.com
"""

import json
import math
import sys
from collections import defaultdict
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public" / "geo"
SIZE = 10


def polygons(path):
    for feature in json.loads(path.read_text())["features"]:
        shape = feature["geometry"]
        yield from [shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]


def cut(ring, axis, at, keep_above):
    """The part of a closed ring on one side of a line of latitude or longitude."""
    out = []
    for a, b in zip(ring[-1:] + ring[:-1], ring, strict=True):
        ina, inb = ((p[axis] >= at) == keep_above for p in (a, b))
        if ina != inb:
            f = (at - a[axis]) / (b[axis] - a[axis])
            p = [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]
            p[axis] = at
            out.append(p)
        if inb:
            out.append(b)
    return out


def strips(rings, axis):
    """{lower edge: rings} for each 10 degree strip that a polygon reaches."""
    values = [p[axis] for p in rings[0]]
    first, last = math.floor(min(values) / SIZE), math.floor((max(values) - 1e-9) / SIZE)
    for i in range(first, last + 1):
        low, high = i * SIZE, (i + 1) * SIZE
        part = [cut(cut(r, axis, low, True), axis, high, False) if r else [] for r in rings]
        if len(part[0]) > 2:
            yield low, [r for r in part if len(r) > 2]


def shore(ring, lon, lat):
    """The ring without the straight edges that the cutting added."""

    def edge(a, b):
        return any(a[0] == b[0] == x for x in (lon, lon + SIZE)) or any(a[1] == b[1] == y for y in (lat, lat + SIZE))

    lines, line = [], []
    for a, b in zip(ring, ring[1:] + ring[:1], strict=True):
        if edge(a, b):
            if len(line) > 1:
                lines.append(line)
            line = []
        else:
            line = [*(line or [a]), b]
    return [*lines, line] if len(line) > 1 else lines


def flat(points):
    """Thousandths of a degree, about 100 m, without repeats."""
    out = []
    for x, y in points:
        p = [round(x * 1000), round(y * 1000)]
        if out[-2:] != p:
            out += p
    return out


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, separators=(",", ":"), ensure_ascii=False))


def main(source):
    squares = defaultdict(lambda: {"land": [], "coast": [], "towns": []})
    for name in ("ne_10m_land", "ne_10m_minor_islands"):
        for polygon in polygons(source / f"{name}.geojson"):
            rings = [[list(p[:2]) for p in ring[:-1]] for ring in polygon]
            for lat, band in strips(rings, 1):
                for lon, part in strips(band, 0):
                    square = squares[f"{lat}_{lon}"]
                    square["land"].append([flat(r) for r in part])
                    square["coast"] += [flat(line) for r in part for line in shore(r, lon, lat)]
    for place in json.loads((source / "ne_10m_populated_places_simple.geojson").read_text())["features"]:
        p = place["properties"]
        lat, lon = p["latitude"], p["longitude"]
        key = f"{math.floor(lat / SIZE) * SIZE}_{math.floor(lon / SIZE) * SIZE}"
        if key in squares:
            squares[key]["towns"].append([p["name"], round(lat, 3), round(lon, 3), p["scalerank"]])
    for key, square in squares.items():
        square["towns"].sort(key=lambda t: t[3])
        write(OUT / "land" / f"{key}.json", square)
    write(OUT / "squares.json", sorted(squares))
    world = [[flat(r) for r in rings] for rings in polygons(source / "ne_110m_land.geojson")]
    write(OUT / "world.json", world)
    print(len(squares), "squares")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
