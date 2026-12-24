"""The public random number: drand's quicknet, a new value every 3 seconds that nobody can predict or choose."""

import datetime as dt
import functools
import hashlib
import time

from .net import Unavailable, fetch_json

CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"
GENESIS, PERIOD_S = 1692803367, 3
RELAYS = ("https://api.drand.sh", "https://drand.cloudflare.com")


def number_at(when):
    """The first beacon number published at or after a moment."""
    seconds = when.timestamp() - GENESIS
    return int(-(-seconds // PERIOD_S)) + 1


def published(number):
    return dt.datetime.fromtimestamp(GENESIS + (number - 1) * PERIOD_S, dt.UTC)


@functools.lru_cache(maxsize=64)
def _read(number):
    """(random value, signature) of one beacon number, both hex, from the first relay that answers."""
    for wait in (1, 3, 6, None):  # a relay can be a few seconds behind the clock
        for relay in RELAYS:
            try:
                got = fetch_json(f"{relay}/{CHAIN}/public/{number}", timeout=15, waits=())
                signature = got["signature"]
                if got["round"] == number and hashlib.sha256(bytes.fromhex(signature)).hexdigest() == got["randomness"]:
                    return got["randomness"], signature
                problem = f"{relay} returned a value that doesn't match its signature"
            except Exception as e:  # noqa: BLE001 - any relay problem means trying the next one
                problem = f"{type(e).__name__}: {e}"
        if wait is None:
            raise Unavailable(f"public random number {number}: {problem}")
        time.sleep(wait)


def value(number):
    """The random value of one beacon number, as hex. Checked against its own signature."""
    return _read(number)[0]


def signature(number):
    """The signature behind that value. It is the key to everything locked until that number."""
    return _read(number)[1]
