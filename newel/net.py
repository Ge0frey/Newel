"""HTTP with timeouts and retries, over IPv4 when it exists.

Some home networks advertise IPv6 without routing it. Python tries those addresses first and hangs, so name
lookups drop them whenever an IPv4 address is available. Importing this module applies that to the whole process,
the Bittensor SDK included.
"""

import json
import socket
import time
import urllib.error
import urllib.request

_lookup = socket.getaddrinfo


def _ipv4_first(*args, **kwargs):
    found = _lookup(*args, **kwargs)
    return [r for r in found if r[0] == socket.AF_INET] or found


if socket.getaddrinfo is not _ipv4_first:
    socket.getaddrinfo = _ipv4_first

AGENT = {"User-Agent": "Mozilla/5.0 (compatible; python-urllib)"}


class Unavailable(Exception):
    """An outside service didn't answer, or refused."""


def fetch(url, timeout=30, waits=(3, 10, 30)):
    """GET a URL and return its bytes. Retries timeouts, 429 and 5xx; other refusals fail at once."""
    for wait in (*waits, None):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            problem = f"HTTP {e.code} from {e.url.split('?')[0]}: {e.read()[:200]!r}"
            if e.code != 429 and e.code < 500:
                raise Unavailable(problem) from e
        except OSError as e:
            problem = f"{type(e).__name__} from {url.split('?')[0]}: {e}"
        if wait is None:
            raise Unavailable(problem)
        time.sleep(wait)


def fetch_json(url, **kwargs):
    return json.loads(fetch(url, **kwargs))
