"""A made-up ocean built from real drifts: the archive's 400 buoys all start on the same day, and the chain and the
website are kept in memory. Everything else is the code that runs in production, the time lock included."""

import datetime as dt
import hashlib
import json
import time
from types import SimpleNamespace

import numpy as np
import pytest
from bittensor.keyfiles import Keypair

from newel import beacon, forecast, miner, sealed, validator
from newel.backtest import Archive
from newel.clock import hours
from newel.geo import to_degrees
from newel.miners import MINERS
from newel.rounds import CLOSES_H
from newel.site import Rejected

DAYS = ("2026-12-15", "2026-12-16", "2026-12-17")
SEED = 1


@pytest.fixture(scope="session")
def archive():
    return Archive()


class Chain:
    """Fingerprints and weights, block by block."""

    netuid = 7

    def __init__(self, uids):
        self.uids, self.block, self.posts, self.rows = uids, 100, [], []

    def head(self):
        return self.block

    def block_after(self, when):
        return self.block

    def hotkeys(self, block=None):
        return self.uids

    def post(self, wallet, text):
        self.block += 1
        self.posts.append((self.block, wallet.hotkey.ss58_address, text))

    def posted(self, hotkey, block=None):
        mine = [p for p in self.posts if p[1] == hotkey and p[0] <= (block or self.block)]
        return (mine[-1][2], mine[-1][0]) if mine else None

    def set_weights(self, wallet, shares):
        self.block += 1
        self.rows.append((self.block, wallet.hotkey.ss58_address, dict(shares)))

    def weights(self, hotkey, block=None):
        return [r for r in self.rows if r[1] == hotkey and r[0] <= (block or self.block)][-1][2]


class Site:
    """What the drop box keeps. One store, seen by several callers."""

    def __init__(self, hotkey, store):
        self.me, self.store = hotkey, store

    def call(self, method, path, body=b"", waits=()):
        if method == "PUT" and "/rounds/" in path:
            head, doc = body.split(b"\n", 1)
            self.store["rounds"][path.split("/")[3]] = json.loads(doc)
        elif path.endswith("/files"):
            self.store["files"][path.split("/")[3], self.me] = body
        elif path == "/api/miners":
            self.store["miners"] = json.loads(json.dumps(body))
        else:
            raise AssertionError(f"unexpected call: {method} {path}")

    def read(self, path):
        if path == "/api/rounds":
            return list(self.store["rounds"].values())
        return self.store["rounds"][path.split("/")[3]]

    def file(self, round_id, hotkey):
        if (round_id, hotkey) not in self.store["files"]:
            raise Rejected(404, "no such file")
        return self.store["files"][round_id, hotkey], "2026-12-15T02:30:00Z"


class World:
    def __init__(self, archive, patch, folder):
        self.archive = archive
        self.wallets = {n: SimpleNamespace(hotkey=Keypair.create_from_uri(f"//{n}")) for n in ("validator", *MINERS)}
        self.key = {n: w.hotkey.ss58_address for n, w in self.wallets.items()}
        self.chain = Chain({k: i for i, k in enumerate(self.key.values())})
        self.store = {"rounds": {}, "files": {}}
        lat0, lon0 = archive.start[:, 0], archive.start[:, 1]
        whole = np.concatenate([archive.past, archive.truth[:, :, 1:]], 2)  # km, hours -24 to 72
        self.track = np.stack(to_degrees(whole[:, 0], whole[:, 1], lat0[:, None], lon0[:, None]), 2)
        self.t0 = self.opens = 0
        self.values = {}
        patch.setattr(sealed, "number_at", lambda when: self.opens)  # these cutoffs are in the past
        unlock, opened = sealed.unlock, {}
        patch.setattr(  # every file is really unlocked once, then remembered
            sealed, "unlock", lambda f, when: opened[f] if f in opened else opened.setdefault(f, unlock(f, when))
        )
        patch.setattr(validator, "read_feed", self.feed)
        patch.setattr(validator.beacon, "value", self.random)
        patch.setattr(forecast, "outlook", self.outlook)
        team = {self.key[n]: n for n in MINERS}
        self.validator = validator.Validator(
            self.chain,
            self.wallets["validator"],
            Site(self.key["validator"], self.store),
            validator.Store(folder / "v.sqlite"),
            team,
        )
        self.miners = miner.Miners(
            self.chain,
            {n: self.wallets[n] for n in MINERS},
            {n: Site(self.key[n], self.store) for n in MINERS},
            folder,
        )
        luck = {n: np.random.default_rng(SEED + i) for i, n in enumerate(MINERS)}  # the same draws in every run
        drawn = miner.round_paths
        patch.setattr(miner, "round_paths", lambda who, *given: drawn(who, *given[:-1], luck[who]))
        patch.setattr(
            miner, "now", lambda: SimpleNamespace(timestamp=lambda: (self.t0 + 2.1) * 3600)
        )  # a round's middle

    def random(self, number):
        """One value per day, so that every run draws the same buoys."""
        return self.values.setdefault(number, hashlib.sha256(f"day {len(self.values)}".encode()).hexdigest())

    def feed(self, start, end):
        """NOAA's feed between two hours, for the round those hours belong to."""
        t0 = start + (28 if end - start == 30 else 4)  # drawing asks for the day before, grading for the days after
        t = t0 + np.arange(-24, 73)
        return {f"b{i:03d}": np.column_stack([t, track]) for i, track in enumerate(self.track)}

    def outlook(self, tracks, t0):
        """The archive's own forecasts, for whichever of its buoys are asked about."""
        i = [int(np.abs(self.track[:, 24] - now).sum(1).argmin()) for now in tracks[:, -1]]
        a = self.archive
        return a.drift[i], {n: a.centre[n][i] for n in ("drift", "free", "good", "seen6", "seen12")}

    def play(self, day, meddle=lambda world, doc: None):
        """One whole round. `meddle` may do mischief after the files are in and before the cutoff."""
        self.t0 = round(hours(f"{day}T06:00Z"))
        self.opens = beacon.number_at(dt.datetime.now(dt.UTC) + dt.timedelta(seconds=5))
        v = self.validator
        v.open(self.t0, self.t0 + 2, self.t0 + CLOSES_H)
        v.seal(v.store.all()[-1])
        self.miners.rounds()
        meddle(self, v.store.all()[-1])
        time.sleep(max(0, (beacon.published(self.opens) - dt.datetime.now(dt.UTC)).total_seconds()) + 1.5)
        v.reveal(v.store.all()[-1])
        drifting = self.store["rounds"][day]
        v.grade(v.store.all()[-1])
        v.weigh()
        assert v.confirm()
        return drifting, self.store["rounds"][day]


@pytest.fixture
def world(archive, monkeypatch, tmp_path):
    return World(archive, monkeypatch, tmp_path)


@pytest.fixture(scope="module")  # no longer: what it replaces must be back in place for the other files' tests
def three_rounds(archive, tmp_path_factory):
    with pytest.MonkeyPatch.context() as patch:
        w = World(archive, patch, tmp_path_factory.mktemp("rounds"))
        w.docs = [w.play(day) for day in DAYS]
        yield w
