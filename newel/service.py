"""What lets the validator and the miners run for weeks with nobody watching."""

import faulthandler
import time
import traceback

from .chain import ChainError
from .clock import now
from .net import Unavailable
from .site import Rejected

HANGS_AFTER_S = 1200
_began = {}  # {loop: when its current turn began}


def say(*words):
    print(now().strftime("%d %b %H:%M:%S"), *words, flush=True)


def attempt(job, *args):
    """Do one job. If it fails, say so and carry on: the jobs after it must not wait for it. True if it worked."""
    try:
        return job(*args) is not False
    except Exception as e:  # noqa: BLE001 - a service outlives any single failure, and says what it was
        about = f" {args[0]['id']}" if args and isinstance(args[0], dict) else ""
        say(f"{job.__name__}{about} failed and will be tried again: {type(e).__name__}: {e}")
        if not isinstance(e, (Unavailable, Rejected, ChainError)):
            traceback.print_exc()
        return False


def forever(job, pause):
    """Repeat a job, more slowly after a failure. If any loop of this program hangs, the program shows where and ends,
    so that whatever started it can start it again."""
    while True:
        _began[job.__name__] = time.time()
        if time.time() - min(_began.values()) < HANGS_AFTER_S:
            faulthandler.dump_traceback_later(HANGS_AFTER_S, exit=True)
        time.sleep(pause if attempt(job) else 3 * pause)
