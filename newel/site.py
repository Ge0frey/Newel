"""Signed calls to Newel's website: how the validator publishes and how miners hand in their files."""

import json
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from bittensor import http_auth

from .net import AGENT, Unavailable, fetch_json


class Rejected(Exception):
    """The website understood the call and said no."""

    def __init__(self, status, reason):
        super().__init__(f"{status}: {reason}")
        self.status = status


class Site:
    def __init__(self, url, signer, validator):
        """signer: this caller's hotkey (a wallet or a keypair). validator: the hotkey the website listens to."""
        self.url = url.rstrip("/")
        self.signer = signer
        self.validator = validator

    def call(self, method, path, body=b"", waits=(2, 6, 15)):
        """Send bytes, or anything JSON can hold, and return the answer. Every retry signs again, with a new nonce."""
        if not isinstance(body, bytes):
            body = json.dumps(body, separators=(",", ":")).encode()
        for wait in (*waits, None):
            target = urlsplit(self.url + path)
            signed = target.path + (f"?{target.query}" if target.query else "")
            headers = http_auth.sign(self.signer, method=method, path=signed, body=body, receiver_ss58=self.validator)
            request = urllib.request.Request(self.url + path, data=body or None, method=method, headers=AGENT | headers)
            try:
                with urllib.request.urlopen(request, timeout=60) as r:
                    return json.loads(r.read())
            except urllib.error.HTTPError as e:
                text = e.read()[:300].decode(errors="replace")
                if e.code != 429 and e.code < 500:
                    raise Rejected(e.code, text) from e
                problem = f"HTTP {e.code}: {text}"
            except OSError as e:
                problem = f"{type(e).__name__}: {e}"
            if wait is None:
                raise Unavailable(f"{method} {path}: {problem}")
            time.sleep(wait)

    def read(self, path):
        """A public page of the API. No signature needed."""
        return fetch_json(self.url + path)

    def file(self, round_id, hotkey):
        """(bytes, when it was received) of a miner's locked file."""
        return locked_file(self.url, round_id, hotkey)


def locked_file(url, round_id, hotkey):
    address = f"{url.rstrip('/')}/api/rounds/{round_id}/files/{hotkey}"
    for wait in (2, 6, None):
        try:
            with urllib.request.urlopen(urllib.request.Request(address, headers=AGENT), timeout=60) as r:
                return r.read(), r.headers["x-newel-received"]
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500:
                raise Rejected(e.code, "no such file") from e
            problem = f"HTTP {e.code}"
        except OSError as e:
            problem = f"{type(e).__name__}: {e}"
        if wait is None:
            raise Unavailable(f"{address}: {problem}")
        time.sleep(wait)
