"""A miner's file: 20 paths for each buoy of a round, locked until the round closes.

Before the lock it is a small header and then plain numbers of a fixed length, so a hostile file can only be refused,
never unpacked into something huge. The header names the round and the miner. That makes copying useless: someone
else's locked file can be uploaded again without opening it, but once open it still carries the other miner's name.
"""

import hashlib
import json

import numpy as np

from .beacon import number_at, signature
from .paths import HOURS, PATHS

UNIT_KM = 0.05  # int16 steps, so a path can reach 1,638 km: far beyond any drift in 72 h
MAGIC = b"NEWEL1\n"
MAX_BYTES = 1_000_000


class BadFile(Exception):
    """The file can't be graded, and why. Its buoys then count as "stays where it is"."""


def pack(round_id, hotkey, ids, paths, about=None):
    paths = np.asarray(paths, float)
    if paths.shape != (len(ids), PATHS, 2, HOURS + 1) or not np.isfinite(paths).all():
        raise ValueError(f"need {PATHS} finite paths of {HOURS + 1} hours for each of {len(ids)} buoys")
    if np.abs(paths).max() > UNIT_KM * 32767:
        raise ValueError("a path leaves the map")
    header = {"round": round_id, "hotkey": hotkey, "buoys": list(ids)} | ({"about": about} if about else {})
    header = json.dumps(header, separators=(",", ":")).encode()
    return MAGIC + header + b"\n" + np.round(paths / UNIT_KM).astype("<i2").tobytes()


def unpack(data, round_id, hotkey, ids):
    """{buoy: (20, 2, 73) km} for the buoys of the round that the file covers."""
    if not data.startswith(MAGIC):
        raise BadFile("not a Newel file")
    try:
        header, body = data[len(MAGIC) :].split(b"\n", 1)
        header = json.loads(header)
        listed = [str(b) for b in header["buoys"]]
        named, for_round = header["hotkey"], header["round"]
    except (ValueError, KeyError, TypeError) as e:
        raise BadFile("the header can't be read") from e
    if named != hotkey:
        raise BadFile(f"made by {named}, handed in by {hotkey}")
    if for_round != round_id:
        raise BadFile(f"made for round {for_round}")
    shape = (len(listed), PATHS, 2, HOURS + 1)
    if len(set(listed)) != len(listed) or len(body) != 2 * int(np.prod(shape)):
        raise BadFile("the paths don't match the list of buoys")
    paths = np.frombuffer(body, "<i2").reshape(shape) * UNIT_KM
    return {b: paths[i] for i, b in enumerate(listed) if b in set(ids)}


def about(data):
    """The extra facts in a file's header. The validator's own file carries the numbers its promises rest on."""
    return json.loads(data[len(MAGIC) :].split(b"\n", 1)[0]).get("about", {})


def lock(plain, opens):
    """Encrypt until a moment. Nobody can open the result earlier, its author included."""
    from bittensor import timelock

    return timelock.encrypt(plain, reveal_round=number_at(opens)).ciphertext


def unlock(locked, opens):
    """Open a locked file. One set to open later than its round closed is refused: its author could have waited to see
    where the buoys went. The key is fetched apart from opening the file, so that a failing network is never taken for a
    bad file: that raises Unavailable, and the miner keeps its place."""
    import bittensor_core
    from bittensor import timelock

    try:
        sealed = timelock.Timelocked.parse(bytes(locked))
    except timelock.TimelockError as e:
        raise BadFile("not a locked file") from e
    if sealed.reveal_round > number_at(opens):
        raise BadFile("locked for longer than the round")
    if sealed.reveal_round < 1:
        raise BadFile("locked until a number that never comes")
    if not sealed.revealed:
        raise timelock.TimelockNotReady(sealed.reveal_round, sealed.reveal_at, sealed.remaining)
    key = signature(sealed.reveal_round)
    try:
        return bittensor_core.decrypt_with_signature(sealed.ciphertext, key)
    except Exception as e:  # the compiled part raises plain ValueErrors
        raise BadFile("the lock can't be opened") from e


def fingerprint(data):
    return hashlib.sha256(data).hexdigest()


def note(round_id, data):
    """What goes on the chain: enough to prove which file was handed in, and for which round."""
    return f"newel:{round_id}:{fingerprint(data)}"
