"""The validator: opens a round a day, grades it three days later, sets weights and answers officers' questions.

Everything it knows is in one SQLite file, and every step can be repeated. After a crash or a night asleep it looks at
the clock and carries on where it stopped. On a new computer it first takes over the rounds that the site has.
"""

import datetime as dt
import json
import sqlite3
import threading
import time
from pathlib import Path

import numpy as np

from . import beacon, rounds, sealed
from .answer import answer, read_rows
from .buoys import read_feed, reporting
from .clock import UTC, day, hours, iso, now
from .miners import MINERS
from .net import Unavailable
from .paths import HOURS, along, first_crossing, turn
from .promise import load_margins, weighted_hour
from .score import DISTANCES, ROUNDS_AVERAGED, pay, weights
from .service import attempt, forever, say
from .site import Rejected

FIRST_HOUR, LAST_HOUR = 8, 20  # a round opens at 08:00 UTC, or once the computer is awake, until 20:00
WAIT_S = 45  # for the miners, before the free model answers alone
PATIENCE_H = 6  # for one round's weights to show on the chain, before the next round is graded anyway
WEIGHTS_EVERY_S = 6 * 3600  # weights go stale on the chain after about 16 hours
WEIGHTS_AGAIN_S = 600  # after a restart the chain usually wants more time between two updates
LIST_EVERY_S = 1800  # a miner that registers can hand in files once the site has heard of it
SHOWN_KM = 25  # the home page shows a promise at this distance
SAMPLES = 12  # and the forecasts of at most this many miners for the same buoy


class Store:
    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, doc TEXT NOT NULL, free BLOB)")
        self.lock = threading.Lock()

    def save(self, doc, free=None):
        with self.lock, self.db:
            self.db.execute(
                "INSERT INTO rounds VALUES (?1, ?2, ?3) "
                "ON CONFLICT (id) DO UPDATE SET doc = ?2, free = ifnull(?3, free)",
                (doc["id"], json.dumps(doc), free),
            )

    def all(self):
        """Every round, oldest first."""
        with self.lock:
            return [json.loads(r[0]) for r in self.db.execute("SELECT doc FROM rounds ORDER BY id")]

    def free(self, round_id):
        """The validator's own file for a round, before it was locked."""
        with self.lock:
            return self.db.execute("SELECT free FROM rounds WHERE id = ?", (round_id,)).fetchone()[0]


def standing(graded):
    """({hotkey: pay}, {hotkey: gains}, {hotkey: how many near-copies shared each gain}) from the graded rounds, oldest
    first. A missed round is None."""
    everyone = {m["hotkey"] for r in graded for m in r["miners"]}
    history = {
        k: [next((m["gain"] for m in r["miners"] if m["hotkey"] == k), None) for r in graded] for k in sorted(everyone)
    }
    shared = {
        k: [next((m.get("crowd", 1) for m in r["miners"] if m["hotkey"] == k), 1) for r in graded] for k in history
    }
    return {k: pay(g, shared[k]) for k, g in history.items()}, history, shared


def example(doc, files):
    """The promise that the site opens with, and what each miner had said about that buoy. It is the kept promise in the
    middle: half of the round's kept promises left more time to spare. None if no promise was kept."""
    kept = [b for b in doc["buoys"] if b["promises"][str(SHOWN_KM)]["state"] == "kept"]
    if not kept:
        return None
    at = [b["promises"][str(SHOWN_KM)] for b in kept]
    buoy = kept[sorted(range(len(kept)), key=lambda i: at[i]["crossed"] - at[i]["promised"])[len(kept) // 2]]
    best = sorted(doc["miners"], key=lambda m: -(m["gain"] if m["gain"] is not None else -9))[:SAMPLES]
    samples = {}
    for hotkey in (m["hotkey"] for m in best):
        paths = files.get(hotkey, {}).get(buoy["id"])
        if paths is None:
            continue
        turned = turn(paths, buoy["bearing"])[:, :, ::3]
        hour = weighted_hour(first_crossing(along(paths, buoy["bearing"]), SHOWN_KM), np.ones(len(paths)))
        drawn = {"step": 3, "along": np.round(turned[:, 0], 1).tolist(), "across": np.round(turned[:, 1], 1).tolist()}
        samples[hotkey] = {"paths": drawn, "promised": round(min(hour, float(HOURS)), 3)}
    return {"buoy": buoy["id"], "km": SHOWN_KM, "samples": samples}


class Validator:
    def __init__(self, chain, wallet, site, store, team=None):
        """team: {hotkey: name in MINERS} for the miners that Newel's team runs, so they can be labelled."""
        self.chain, self.wallet, self.site, self.store = chain, wallet, site, store
        self.me = wallet.hotkey.ss58_address
        self.team = team or {}
        self.margins = load_margins("m1")
        self.weighed = self.listed = 0.0
        self.untold = set()  # rounds that changed here and that the site may not know of yet

    # ---------- rounds ----------

    def recover(self):
        """Take over the rounds that the site has and this computer doesn't. Without this, a validator that moved would
        open today's round a second time. The free model's own file is fetched once it is needed."""
        known = {r["id"]: r["state"] for r in self.store.all()}
        heads = self.site.read("/api/rounds")
        told = {head["id"]: head["state"] for head in heads}
        far = {None: 0, "open": 1, "sealed": 2, "drifting": 3}  # graded and skipped are the end of a round
        self.untold |= {k for k, state in known.items() if far.get(state, 4) > far.get(told.get(k), 4)}
        for head in heads:
            if head["id"] in known:
                continue
            doc = self.site.read(f"/api/rounds/{head['id']}")
            if doc["state"] == "open":
                try:
                    self.site.file(doc["id"], self.me)
                    doc["state"] = "sealed"  # the site only hears of this at the cutoff
                except Rejected:
                    pass  # not locked yet: the next step does it
            self.store.save(doc)
            say(f"round {doc['id']} taken over from the site: {doc['state']}")

    def graded(self):
        return [r for r in self.store.all() if r["state"] == "graded"]

    def shares(self):
        """The weights in force, by the pay of the last graded rounds."""
        return weights(standing(self.graded())[0], self.me)

    def due(self):
        """What today's clock asks for: "open", "skip" or None."""
        at = now()
        if any(r["id"] == at.date().isoformat() for r in self.store.all()):
            return None
        if at.hour >= LAST_HOUR:
            return "skip"
        # only in the first minutes of an hour, so that no round lasts much less than an hour
        return "open" if at.hour >= FIRST_HOUR and at.minute < 10 else None

    def open(self, t0=None, opens=None, closes=None):
        t0 = int(now().timestamp() // 3600) - rounds.OPENS_H if t0 is None else t0
        fit = reporting(read_feed(t0 - 28, t0 + 2), t0)
        if len(fit) < 4 * rounds.BUOYS:
            raise Unavailable(f"only {len(fit)} buoys reported a full day")
        at = now() - dt.timedelta(seconds=6)
        number = beacon.number_at(at)
        asked = rounds.question(
            t0, at.timestamp() / 3600 if opens is None else opens, closes or t0 + rounds.CLOSES_H, number,
            beacon.value(number), fit,
        )  # fmt: skip
        doc = {
            "id": asked["id"],
            "state": "open",
            "start": asked["start"],
            "opens": asked["opens"],
            "closes": asked["closes"],
            "beacon": number,
            "random": asked["random"],
            "margin_version": self.margins["version"],
            "question": asked,
            "miners": [],
            "buoys": [],
        }
        self.store.save(doc)
        self.publish(doc)
        say(f"round {doc['id']} is open until {doc['closes']}: {rounds.BUOYS} of {len(fit)} buoys")

    def skip(self):
        today = now().date().isoformat()
        doc = {"id": today, "state": "skipped", "start": f"{today}T{FIRST_HOUR - rounds.OPENS_H:02d}:00Z"}
        doc |= {"margin_version": self.margins["version"], "miners": [], "buoys": [], "note": "no round this day"}
        self.store.save(doc)
        self.publish(doc)
        say(f"no round on {today}: this computer was off between {FIRST_HOUR}:00 and {LAST_HOUR}:00 UTC")

    def miss(self, doc):
        doc |= {"state": "skipped", "note": "the validator stopped before it had locked its own file"}
        self.store.save(doc)
        self.publish(doc)

    def seal(self, doc):
        """Lock the free model's paths and hand them in like any miner, before the round closes."""
        asked = doc["question"]
        free, about = rounds.baseline(asked, self.margins)
        about["shares"] = {k: round(v, 6) for k, v in self.shares().items() if k != self.me}
        plain = sealed.pack(doc["id"], self.me, rounds.ids(asked), free, about)
        locked = sealed.lock(plain, dt.datetime.fromtimestamp(hours(doc["closes"]) * 3600, UTC))
        self.chain.post(self.wallet, sealed.note(doc["id"], locked))
        self.site.call("POST", f"/api/rounds/{doc['id']}/files", locked)
        self.store.save({**doc, "state": "sealed"}, plain)
        say(f"round {doc['id']}: the free model's file is locked and on the chain")

    def collect(self, doc, block):
        """({hotkey: {buoy: paths}}, [the miners' lines for the record]) from the files on the site. A file counts when
        its fingerprint was on the chain at the cutoff."""
        closes = dt.datetime.fromtimestamp(hours(doc["closes"]) * 3600, UTC)
        ids, files, lines = rounds.ids(doc["question"]), {}, []
        for hotkey, uid in self.chain.hotkeys(block).items():
            if hotkey == self.me:
                continue
            try:
                locked, received = self.site.file(doc["id"], hotkey)
            except Rejected:
                continue
            who = MINERS.get(self.team.get(hotkey), {})
            line = {"hotkey": hotkey, "uid": uid, "name": who.get("name", f"{hotkey[:6]}…{hotkey[-4:]}")}
            line |= {"fingerprint": sealed.fingerprint(locked), "received": received, "note": None}
            line |= {"gain": None, "path_gain": None, "promise_gain": None, "weight": 0}
            on_chain = self.chain.posted(hotkey, block)
            try:
                if not on_chain or on_chain[0] != sealed.note(doc["id"], locked):
                    raise sealed.BadFile("its fingerprint wasn't on the chain at the cutoff")
                files[hotkey] = sealed.unpack(sealed.unlock(locked, closes), doc["id"], hotkey, ids)
            except sealed.BadFile as e:
                line["note"] = str(e)
            lines.append(line)
        return files, lines

    def record(self, doc, files, went=None):
        plain = self.store.free(doc["id"])
        if plain is None:  # locked on another computer; everyone can open it by now
            locked, _ = self.site.file(doc["id"], self.me)
            plain = sealed.unlock(locked, dt.datetime.fromtimestamp(hours(doc["closes"]) * 3600, UTC))
            self.store.save(doc, plain)
        about, ids = sealed.about(plain), rounds.ids(doc["question"])
        opened = sealed.unpack(plain, doc["id"], self.me, ids)
        free = np.stack([opened[b] for b in ids])
        kept = rounds.promises(doc["question"], about, free, files, about["shares"], self.margins, went)
        return kept, about, free

    def reveal(self, doc):
        """After the cutoff: everyone can open the files, so the promises go on record before the buoys have drifted."""
        block = self.chain.block_after(dt.datetime.fromtimestamp(hours(doc["closes"]) * 3600, UTC))
        files, lines = self.collect(doc, block)
        buoys, about, _ = self.record(doc, files)
        for m in lines:
            m["weight"] = about["shares"].get(m["hotkey"], 0)
        doc = {**doc, "state": "drifting", "block": block, "miners": lines, "buoys": buoys, "validator": self.me}
        doc["shares"] = about["shares"]  # whose paths the promises rest on; nobody's: the free model's
        locked, received = self.site.file(doc["id"], self.me)
        doc["free"] = {"fingerprint": sealed.fingerprint(locked), "received": received}
        self.store.save(doc)
        self.publish(doc)
        say(f"round {doc['id']}: {len(files)} of {len(lines)} files opened, now drifting")

    def grade(self, doc):
        t0 = round(hours(doc["start"]))
        went = rounds.where_they_went(doc["question"], read_feed(t0 - 4, t0 + 76))
        files, lines = self.collect(doc, doc["block"])
        buoys, about, free = self.record(doc, files, went)
        got = rounds.scores(doc["question"], about, free, files, went)
        for m in lines:
            if m["hotkey"] in got:
                m["path_gain"], m["promise_gain"], m["gain"] = (round(float(g), 6) for g in got[m["hotkey"]][:3])
                m["crowd"] = got[m["hotkey"]][3]
        earlier = [r for r in self.graded() if r["id"] < doc["id"]]
        pays, history, shared = standing([*earlier, {"miners": lines}])
        share = weights(pays, self.me)
        for m in lines:
            m["weight"] = round(share.get(m["hotkey"], 0), 6)
            m["gains"] = history[m["hotkey"]][-ROUNDS_AVERAGED:]
            m["crowds"] = shared[m["hotkey"]][-ROUNDS_AVERAGED:]
        doc = {
            **doc,
            "state": "graded",
            "miners": lines,
            "buoys": buoys,
            "weights": share,
            "shares": about["shares"],
            "graded": iso(time.time() / 3600),
        }
        doc["shown"] = example(doc, files)
        self.store.save(doc)
        self.weighed = 0
        self.publish(doc)
        kept = [b["promises"]["25"]["state"] for b in buoys]
        say(f"round {doc['id']} is graded: {len(went)} buoys, {kept.count('kept')} kept, {kept.count('broken')} broken")

    def settled(self):
        """Whether the last graded round has its weights on the chain, or has waited long enough for them. After a sleep
        several rounds can be ready at once. Each needs its own weights there before the next one replaces them."""
        done = self.graded()
        if not done or "weights_block" in done[-1]:
            return True
        return time.time() / 3600 - hours(done[-1]["graded"]) > PATIENCE_H

    def weigh(self):
        share = self.shares()
        self.chain.set_weights(self.wallet, share)
        self.weighed = time.time()
        say(f"weights sent: {len(share)} with a share")

    def confirm(self):
        """Once the chain shows the weights, note the block in the round they come from. The chain may reveal them only
        some time after they were sent, so this is tried again until they are there."""
        done = self.graded()
        if not done or "weights_block" in done[-1]:
            return True
        block, share = self.chain.head(), self.shares()
        held = self.chain.weights(self.me, block)
        if any(abs(held.get(k, 0) - share.get(k, 0)) > 1e-3 for k in set(held) | set(share)):
            return False
        doc = {**done[-1], "weights_block": block}
        self.store.save(doc)
        self.publish(doc)
        self.introduce()
        say(f"round {doc['id']}: its weights are on the chain at block {block}")
        return True

    # ---------- the site ----------

    def publish(self, doc):
        self.untold.add(doc["id"])
        rows = [
            [b["id"], d, p["state"], p["promised"], p["crossed"], b["lat"], b["lon"]]
            for b in doc["buoys"]
            for d in DISTANCES
            for p in [b["promises"][str(d)]]
        ]
        names = ("id", "state", "start", "opens", "closes", "margin_version", "note")
        head = {k: doc[k] for k in names if k in doc} | {"rows": rows}
        parts = [json.dumps(x, separators=(",", ":"), ensure_ascii=False).encode() for x in (head, doc)]
        self.site.call("PUT", f"/api/rounds/{doc['id']}", b"\n".join(parts))
        self.untold.discard(doc["id"])

    def introduce(self):
        """Tell the site who is registered, how they rank, which promise to open with and which subnet this is."""
        uids = self.chain.hotkeys()
        graded = self.graded()
        pays, history, shared = standing(graded)
        share = weights(pays, self.me)
        latest = next((r for r in reversed(graded) if r.get("shown")), None)
        shown, samples = None, {}
        if latest:
            names = ("id", "state", "start", "opens", "closes", "margin_version", "block", "validator", "shares")
            samples = latest["shown"]["samples"]
            shown = {"km": latest["shown"]["km"], "round": {k: latest[k] for k in names if k in latest}}
            shown["round"]["miners"] = latest["miners"]
            shown["round"]["buoys"] = [b for b in latest["buoys"] if b["id"] == latest["shown"]["buoy"]]
        cards = []

        def rank(hotkey):  # by share, then by average gain; the hotkey only so that ties keep their order
            last = [g or 0 for g in history.get(hotkey, [])[-ROUNDS_AVERAGED:]]
            return -share.get(hotkey, 0), -sum(last), hotkey

        for hotkey in sorted(set(uids) - {self.me}, key=rank):
            who = MINERS.get(self.team.get(hotkey))
            card = who or {"name": f"{hotkey[:6]}…{hotkey[-4:]}", "strategy": "", "cheat": False}
            card = card | {"hotkey": hotkey, "uid": uids[hotkey], "team": bool(who), "sample": samples.get(hotkey)}
            card |= {"share": round(share.get(hotkey, 0), 6), "crowd": shared.get(hotkey, [1])[-1]}
            cards.append(card | {"gains": history.get(hotkey, [])})
        ranking = {"updated": iso(now().timestamp() / 3600), "rounds": [r["id"] for r in graded], "shown": shown}
        block = next((r["weights_block"] for r in reversed(graded) if "weights_block" in r), None)
        ranking |= {"miners": cards, "netuid": self.chain.netuid, "block": block}
        self.site.call(
            "PUT", "/api/miners", {"hotkeys": uids, "ranking": ranking, "status": {"netuid": self.chain.netuid}}
        )
        self.listed = time.time()

    # ---------- officers ----------

    def reply(self):
        work = self.site.call("GET", "/api/work", waits=(2,))
        clock = dt.datetime.fromisoformat(work["now"])
        for i in work["incidents"]:
            attempt(self.decide, i, clock)

    def decide(self, i, clock):
        """Answer a question once it is ready: every paid miner has sent its paths, or 45 seconds have passed."""
        share = self.shares()
        sent = {f["hotkey"]: read_rows(f["paths"]) for f in i["forecasts"]}
        paid = {k for k, v in share.items() if v > 0 and k != self.me}
        waited = (clock - dt.datetime.fromisoformat(i["asked"])).total_seconds()
        if not (paid and paid <= set(sent)) and waited < WAIT_S and (paid or waited < 1):
            return
        share = {k: v for k, v in share.items() if k != self.me}
        said = answer(i["sightings"], i["place"], sent, share, self.margins)
        self.site.call("PUT", f"/api/answers/{i['id']}", said)
        say(f"incident {i['id']}: {said['kind']}, {said['miners']} miners, {waited:.0f} s after it was asked")

    # ---------- the day ----------

    def step(self):
        """Do whatever the clock asks for, once. Each job stands alone, so today's round and the weights don't wait for
        one that fails. Only grading goes in order, because a round's pay rests on the rounds before it."""
        fine = [True]
        if time.time() - self.listed > LIST_EVERY_S:
            fine.append(attempt(self.introduce))
        if what := self.due():
            fine.append(attempt(self.open if what == "open" else self.skip))
        grading = True
        for doc in self.store.all():
            if doc["id"] in self.untold and doc["state"] != "sealed":  # that state stays here until the cutoff
                fine.append(attempt(self.publish, doc))
            closed = now().timestamp() / 3600 - hours(doc["closes"]) if "closes" in doc else 0
            if doc["state"] == "open" and closed < 0:
                fine.append(attempt(self.seal, doc))
            elif doc["state"] == "open":
                fine.append(attempt(self.miss, doc))
            elif doc["state"] == "sealed" and closed > 30 / 3600:
                fine.append(attempt(self.reveal, doc))
            elif doc["state"] == "drifting" and now().timestamp() / 3600 > hours(doc["start"]) + rounds.GRADED_H:
                if grading and self.settled():
                    grading = attempt(self.grade, doc)
        if time.time() - self.weighed > WEIGHTS_EVERY_S and not attempt(self.weigh):
            self.weighed = time.time() - WEIGHTS_EVERY_S + WEIGHTS_AGAIN_S
        attempt(self.confirm)
        return grading and all(fine)

    def run(self):
        self.recover()
        threading.Thread(target=forever, args=(self.reply, 5), daemon=True).start()
        say(f"validating as {self.me}. Rounds so far: {len(self.store.all())}. Today is {day(time.time() / 3600)}")
        forever(self.step, 20)
