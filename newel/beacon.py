"""The public random number: drand's quicknet, a new value every 3 seconds that nobody can predict or choose."""

import datetime as dt
import hashlib

from .net import fetch_json

CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"
GENESIS, PERIOD_S = 1692803367, 3
RELAYS = ("https://api.drand.sh", "https://drand.cloudflare.com")


def number_at(when):
    """The first beacon number published at or after a moment."""
    seconds = when.timestamp() - GENESIS
    return int(-(-seconds // PERIOD_S)) + 1


def published(number):
    return dt.datetime.fromtimestamp(GENESIS + (number - 1) * PERIOD_S, dt.UTC)


def value(number):
    """The random value of one beacon number, as hex. Checked against its own signature."""
    problem = None
    for relay in RELAYS:
        try:
            got = fetch_json(f"{relay}/{CHAIN}/public/{number}", timeout=15, waits=(2, 5))
        except Exception as e:  # noqa: BLE001 - any relay problem means trying the next one
            problem = e
            continue
        if got["round"] == number and hashlib.sha256(bytes.fromhex(got["signature"])).hexdigest() == got["randomness"]:
            return got["randomness"]
        problem = ValueError(f"{relay} returned a value that doesn't match its signature")
    raise problem
