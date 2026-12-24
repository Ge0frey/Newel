"""F1: files stay shut until the cutoff, and belong to whoever made them."""

import datetime as dt
import struct
import time

import numpy as np
import pytest
from bittensor import timelock

from newel import beacon, sealed
from newel.net import Unavailable

IDS = ["a", "b"]
PATHS = np.random.default_rng(1).normal(size=(2, 20, 2, 73)) * 30


def test_a_file_opens_after_the_cutoff_and_not_before(monkeypatch):
    opens = dt.datetime.now(dt.UTC) + dt.timedelta(seconds=7)
    locked = sealed.lock(sealed.pack("2026-12-24", "me", IDS, PATHS), opens)
    with pytest.raises(timelock.TimelockNotReady):
        sealed.unlock(locked, opens)
    time.sleep(max(0, (opens - dt.datetime.now(dt.UTC)).total_seconds()) + 4)
    with monkeypatch.context() as cut:  # a lost connection is never the miner's fault
        cut.setattr(beacon, "fetch_json", lambda *a, **k: (_ for _ in ()).throw(Unavailable("no network")))
        cut.setattr(beacon.time, "sleep", lambda s: None)
        with pytest.raises(Unavailable):
            sealed.unlock(locked, opens)
    paths = sealed.unpack(sealed.unlock(locked, opens), "2026-12-24", "me", IDS)
    assert np.abs(paths["b"] - PATHS[1]).max() <= sealed.UNIT_KM / 2 + 1e-9
    for at in (0, 40, 100, 200, len(locked) // 2, len(locked) - 30):  # damaged anywhere, it is refused
        with pytest.raises(sealed.BadFile):
            sealed.unlock(locked[:at] + bytes([locked[at] ^ 255]) + locked[at + 1 :], opens)
    for number in (0, 1):  # a false opening time in the last eight bytes
        with pytest.raises(sealed.BadFile):
            sealed.unlock(locked[:-8] + struct.pack("<Q", number), opens)


def test_a_file_that_opens_too_late_is_refused():
    closes = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5)
    late = sealed.lock(sealed.pack("2026-12-24", "me", IDS, PATHS), closes + dt.timedelta(hours=70))
    with pytest.raises(sealed.BadFile, match="longer than the round"):
        sealed.unlock(late, closes)


@pytest.mark.parametrize(
    ("round_id", "hotkey", "why"),
    [("2026-12-24", "copier", "made by me, handed in by copier"), ("2026-12-25", "me", "made for round 2026-12-24")],
)
def test_a_file_only_counts_for_its_maker_and_its_round(round_id, hotkey, why):
    with pytest.raises(sealed.BadFile, match=why):
        sealed.unpack(sealed.pack("2026-12-24", "me", IDS, PATHS), round_id, hotkey, IDS)


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"hello",
        sealed.MAGIC,
        sealed.MAGIC + b"{}\n",
        sealed.MAGIC + b"[1]\n",
        sealed.MAGIC + b'{"round":"r","hotkey":"me","buoys":["a","a"]}\n',
        sealed.MAGIC + b'{"round":"r","hotkey":"me","buoys":["a"]}\n' + b"\0" * 9,
        sealed.MAGIC + b'{"round":"r","hotkey":"me","buoys":5}\n',
    ],
)
def test_nonsense_is_refused_not_crashed_on(data):
    with pytest.raises(sealed.BadFile):
        sealed.unpack(data, "r", "me", ["a"])


def test_garbage_in_place_of_a_locked_file():
    with pytest.raises(sealed.BadFile):
        sealed.unlock(b"not a lock at all", dt.datetime.now(dt.UTC))
