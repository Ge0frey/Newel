"""Checks a round from public data only: NOAA's positions, drand's random number, the miners' own files and the chain.

Live rounds are recomputed with the same code the validator runs. Archived days were never sealed, so for those the
archive is rebuilt from the data in this repository and compared with what the site shows.
"""

import datetime as dt
import json
from pathlib import Path

import numpy as np

from . import beacon, rounds, sealed
from .buoys import draw, hourly, read_feed
from .clock import UTC, hours, iso, now
from .geo import to_km
from .net import Unavailable, fetch_json
from .paths import HOURS
from .promise import load_margins
from .score import DISTANCES, pay, weights
from .site import Rejected, locked_file

MATCHES, DIFFERS, TOO_EARLY = 0, 1, 2
SAME_KM = 0.1
SAME_GAIN = 1e-4  # gains are published with six decimals
SAME_WEIGHT = 1e-3  # the chain keeps weights as whole numbers of a 65,535th


class Report:
    def __init__(self, out=print):
        self.out, self.problems = out, []

    def line(self, name, text, good=True):
        self.out(f"  {name:22s}{text}")
        if not good:
            self.problems.append(f"{name}: {text}")
        return good

    def end(self, success):
        if not self.problems:
            self.out(success)
            return MATCHES
        self.out("does not match:")
        for p in self.problems:
            self.out(f"  {p}")
        return DIFFERS


def km_apart(a, b):
    """Distance between two tracks of (hours, 2) positions, hour by hour."""
    return np.hypot(*to_km(a[:, 0], a[:, 1], b[:, 0], b[:, 1]))


def km_between(a, b):
    """The largest of these distances."""
    return float(km_apart(a, b).max())


def before_late_reports(reports, t0, noted):
    """The hours at which a published track differs from NOAA's feed only because some reports hadn't arrived yet when
    the round was graded, or None if that isn't the reason. The validator fills a gap in a straight line, and holds the
    last position for one hour. So for every stretch that differs, leaving out some of NOAA's reports inside it must
    give the published track."""
    full = hourly(reports, t0, 0, HOURS)
    if full is None:
        return None
    off = np.flatnonzero(km_apart(full, noted) > SAME_KM)
    for run in np.split(off, np.flatnonzero(np.diff(off) > 1) + 1):
        t = reports[:, 0] - t0
        inside = np.flatnonzero((t > run[0] - 1) & ((t < run[-1] + 1) | (run[-1] == HOURS)))
        for i, j in ((i, j) for i in inside for j in inside[::-1] if j >= i):
            fewer = np.delete(reports, np.s_[i : j + 1], 0)
            then = hourly(fewer, t0, 0, HOURS)
            if then is not None and km_apart(then, noted)[run].max() <= SAME_KM:
                reports = fewer
                break
        else:
            return None
    return off if km_between(hourly(reports, t0, 0, HOURS), noted) <= SAME_KM else None


def live(doc, get_file, chain, read=read_feed, random=beacon.value, out=print):
    """Recompute a graded round. `get_file(hotkey)` returns a miner's locked file as it was handed in."""
    say = Report(out)
    asked, me = doc["question"], doc["validator"]
    ids, closes = rounds.ids(asked), dt.datetime.fromtimestamp(hours(doc["closes"]) * 3600, UTC)
    margins = load_margins(doc["margin_version"])

    same = random(asked["beacon"]) == asked["random"]
    say.line("random number", f"{'is' if same else 'is NOT'} drand's number {asked['beacon']}", same)
    redrawn = draw(asked["reporting"], asked["random"], rounds.BUOYS)
    say.line("buoys", f"{len(set(redrawn) & set(ids))} of {len(ids)} redrawn from it", redrawn == ids)

    named = {me: "Free model", **{m["hotkey"]: m["name"] for m in doc["miners"]}}
    published = {m["hotkey"]: m for m in doc["miners"]}
    opened, matched, plain = {}, 0, None
    for hotkey, name in named.items():
        try:
            locked = get_file(hotkey)
        except (Rejected, FileNotFoundError):
            say.line(name, "its file is missing", False)
            continue
        print_ = sealed.fingerprint(locked)
        if hotkey in published and print_ != published[hotkey]["fingerprint"]:
            say.line(name, f"its file was CHANGED: {print_[:16]}…, not {published[hotkey]['fingerprint'][:16]}…", False)
            continue
        on_chain = chain.posted(hotkey, doc["block"])
        if on_chain and on_chain[0] == sealed.note(doc["id"], locked):
            matched += 1
        elif not published.get(hotkey, {}).get("note"):
            say.line(name, "its file does NOT match the fingerprint on the chain", False)
            continue
        try:
            whole = sealed.unlock(locked, closes)
            opened[hotkey] = sealed.unpack(whole, doc["id"], hotkey, ids)
            plain = whole if hotkey == me else plain
        except sealed.BadFile as e:
            if not published.get(hotkey, {}).get("note"):
                say.line(name, str(e), False)
        if published.get(hotkey, {}).get("note"):
            opened.pop(hotkey, None)
            say.line(name, f"didn't count: {published[hotkey]['note']}")
    say.line("files checked", str(len(named)))
    say.line("fingerprints matched", f"{matched} of {len(named)}, on the chain at block {doc['block']}")
    if plain is None:
        say.line("free model", "without its file nothing can be scored", False)
        return say.end("")

    about = sealed.about(plain)
    same = about["question"] == rounds.digest(asked)
    say.line("question", "is the one that was locked" if same else "was CHANGED after the round closed", same)

    noted = {b["id"]: np.array(b["positions"]) for b in doc["buoys"] if b["positions"]}
    t0 = round(hours(doc["start"]))
    feed = read(t0 - 4, t0 + 76)
    noaa = rounds.where_they_went(asked, feed)
    moved = [b for b in noted if b not in noaa or km_between(noaa[b], noted[b]) > SAME_KM]
    late = {b: off for b in moved if b in noaa and (off := before_late_reports(feed[b], t0, noted[b])) is not None}
    moved = [b for b in moved if b not in late]
    say.line("positions", f"{len(noted) - len(moved)} of {len(noted)} buoys where NOAA has them", not moved)
    for b, off in late.items():
        far, when = km_between(noaa[b], noted[b]), f"hour {off[0]}" + (f" to {off[-1]}" if len(off) > 1 else "")
        out(f"    {b}: NOAA got a report after the grading. It moves {when} by {far:.1f} km. Scored as graded.")
        noaa[b] = noted[b]
    if moved:
        out(f"    NOAA now differs for {', '.join(moved)}. The scores below use its positions.")

    model = opened.pop(me)
    if missing := [b for b in ids if b not in model]:
        say.line("free model", f"has no paths for {', '.join(missing)}: not the buoys that were asked about", False)
        return say.end("")
    free = np.stack([model[b] for b in ids])
    went = {b: noaa[b] for b in noted if b in noaa}
    again = rounds.scores(asked, about, free, opened, went)
    pays = {}
    for hotkey, m in published.items():
        if m["gain"] is None:
            continue
        if hotkey not in again:
            say.line(m["name"], "can't be scored again", False)
            continue
        mine = float(again[hotkey][2])
        crowd, told = again[hotkey][3], m.get("crowd", 1)
        text = f"gain {100 * mine:+.2f}%"
        if abs(mine - m["gain"]) > SAME_GAIN:
            say.line(m["name"], f"{text}, published {100 * m['gain']:+.2f}%", False)
        elif crowd != told:
            say.line(m["name"], f"{text}, payment shared by {crowd}, published {told}", False)
        else:
            say.line(m["name"], text + (f", payment shared by {crowd} near-copies" if crowd > 1 else ""))
        pays[hotkey] = pay([*m["gains"][:-1], mine], [*m.get("crowds", [1])[:-1], crowd])

    kept = rounds.promises(asked, about, free, opened, about["shares"], margins, went)
    wrong = [
        f"{b['id']} at {d} km"
        for b, p in zip(kept, doc["buoys"], strict=True)
        for d in map(str, DISTANCES)
        if b["promises"][d]["state"] != p["promises"][d]["state"]
        or abs((b["promises"][d]["promised"] or 0) - (p["promises"][d]["promised"] or 0)) > 0.01
    ]
    total = len(kept) * len(DISTANCES)
    say.line(
        "promises", f"{total - len(wrong)} of {total} the same" + (f", not {wrong[0]}" if wrong else ""), not wrong
    )

    share = weights(pays, me)
    if "weights_block" not in doc:
        say.line("weights", "not on the chain yet")
        return say.end("matches so far. Check again once its weights are on the chain.") or TOO_EARLY
    held = chain.weights(me, doc["weights_block"])
    off = max((abs(held.get(k, 0) - share.get(k, 0)) for k in set(held) | set(share)), default=1)
    text = ", ".join(f"{named.get(k, k)} {100 * v:.1f}%" for k, v in sorted(share.items(), key=lambda x: -x[1]))
    say.line("weights", text.replace("Free model", "burned"), off <= SAME_WEIGHT)
    return say.end(f"matches the chain, weights set at block {doc['weights_block']}")


def archived(doc, held_npz=None, read=read_feed, out=print):
    """Rebuild an archived test day from the data in this repository, and check its tracks against NOAA."""
    from .archive import build
    from .backtest import DATES, Archive

    say = Report(out)
    out(f"{doc['id']} is an archived test day. Nothing was sealed or put on the chain.")
    mine = next(r for r in json.loads(json.dumps(build()[0]))["rounds"] if r["id"] == doc["id"])
    for m, p in zip(mine["miners"], doc["miners"], strict=True):
        good = abs(m["gain"] - p["gain"]) <= SAME_GAIN
        say.line(m["name"], f"gain {100 * m['gain']:+.2f}%" + ("" if good else f", site {100 * p['gain']:+.2f}%"), good)
    same = [b["promises"] == p["promises"] and b["fans"] == p["fans"] for b, p in zip(mine["buoys"], doc["buoys"])]  # noqa: B905
    whole = len(same) == len(mine["buoys"]) and all(same)
    say.line("buoys", f"{sum(same)} of {len(mine['buoys'])} with the same paths and promises as the site", whole)

    a, day = held_npz or Archive(), DATES.index(doc["id"])
    t0 = round(hours(doc["start"]))
    feed = read(t0 - 4, t0 + 76)
    grid, close = np.arange(HOURS + 1), 0
    for start, truth in zip(a.start[a.date == day], a.truth[a.date == day], strict=True):
        for reports in feed.values():
            now_ = np.abs(reports[:, 0] - t0) <= 1
            if not now_.any() or np.hypot(*to_km(*reports[now_][0, 1:], *start)) > 5:
                continue
            lon = np.degrees(np.unwrap(np.radians(reports[:, 2])))
            track = to_km(
                np.interp(t0 + grid, reports[:, 0], reports[:, 1]), np.interp(t0 + grid, reports[:, 0], lon), *start
            )
            if np.hypot(*(np.stack(track) - truth)).max() <= 1:
                close += 1
                break
    say.line(
        "tracks", f"{close} of {len(same)} found in NOAA's feed, within 1 km all the way", close >= 0.9 * len(same)
    )
    return say.end("matches the site")


def main(round_id, url, network, folder=None, out=print):
    """`folder`: check files saved there as <hotkey>.locked instead of downloading them."""
    out(f"Round {round_id}")
    try:
        doc = fetch_json(f"{url}/api/rounds/{round_id}", waits=(2,))
    except Unavailable as e:
        if "HTTP 404" not in str(e):
            raise
        past = {r["id"]: r for r in fetch_json(f"{url}/archive.json")["rounds"]}
        if round_id not in past:
            out("There is no such round.")
            return DIFFERS
        return archived(past[round_id], out=out)
    if doc["state"] == "skipped":
        out(f"No round this day: {doc['note']}.")
        return TOO_EARLY
    if doc["state"] != "graded":
        ready = hours(doc["start"]) + rounds.GRADED_H
        left = ready - now().timestamp() / 3600
        out(f"Still drifting. It can be checked after {iso(ready)}, in {max(left, 0):.0f} hours.")
        return TOO_EARLY
    from .chain import Chain, ChainError

    chain = Chain(network, fetch_json(f"{url}/api/status")["netuid"])
    try:
        get = (lambda k: (Path(folder) / f"{k}.locked").read_bytes()) if folder else None
        return live(doc, get or (lambda k: locked_file(url, round_id, k)[0]), chain, out=out)
    except ChainError as e:
        out(f"The check stopped, because the chain can't be read: {e}.")
        return DIFFERS
    finally:
        chain.close()
