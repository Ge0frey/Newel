"""The team's four miners. One program serves them all, because they read the same ocean data; each has its own key,
its own file and its own fingerprint."""

import datetime as dt
import time
from pathlib import Path

import numpy as np

from . import forecast, rounds, sealed
from .answer import forecast_rows
from .clock import UTC, hours, now
from .miners import incident_paths, middle_lines, round_paths
from .promise import load_margins
from .site import Rejected
from .validator import say


class Miners:
    def __init__(self, chain, wallets, sites, folder):
        """wallets and sites: {name in MINERS: its wallet, its signed line to the website}."""
        self.chain, self.wallets, self.sites, self.folder = chain, wallets, sites, Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.any = next(iter(sites.values()))
        self.spread = load_margins("m1")["spread_km"]
        self.sent = set()

    def rounds(self):
        """Forecast, lock and hand in every open round, once per miner. A locked file is kept, so after a crash the
        same one is handed in again."""
        for r in self.any.read("/api/rounds"):
            if r["state"] != "open" or now().timestamp() / 3600 > hours(r["closes"]) - 1 / 60:
                continue
            todo = [who for who in self.wallets if not (self.folder / f"{r['id']}-{who}.sent").exists()]
            if not todo:
                continue
            asked = self.any.read(f"/api/rounds/{r['id']}")["question"]
            closes = dt.datetime.fromtimestamp(hours(asked["closes"]) * 3600, UTC)
            _, lines = forecast.outlook(rounds.tracks(asked), round(hours(asked["start"])))
            for who in todo:
                file = self.folder / f"{asked['id']}-{who}.locked"
                if not file.exists():
                    own = np.random.default_rng()
                    paths = round_paths(who, lines, self.spread, rounds.public_rng(asked), own)
                    hotkey = self.wallets[who].hotkey.ss58_address
                    file.write_bytes(sealed.lock(sealed.pack(asked["id"], hotkey, rounds.ids(asked), paths), closes))
                locked = file.read_bytes()
                self.chain.post(self.wallets[who], sealed.note(asked["id"], locked))
                self.sites[who].call("POST", f"/api/rounds/{asked['id']}/files", locked)
                file.with_suffix(".sent").touch()
                say(f"round {asked['id']}: {who} handed in {sealed.fingerprint(locked)[:12]}…")

    def incidents(self):
        for i in self.any.call("GET", "/api/work", waits=(2,))["incidents"]:
            question = len(i["sightings"])
            todo = [who for who in self.wallets if (i["id"], question, who) not in self.sent]
            if not todo:
                continue
            lines, t0 = middle_lines(i["sightings"])
            if not all(np.isfinite(line).all() for line in lines.values()):
                self.sent |= {(i["id"], question, who) for who in todo}  # no ocean data there: nothing to say
                continue
            for who in todo:
                public = np.random.default_rng(round(t0 * 60))
                paths = incident_paths(who, lines, self.spread, public if who == "copier" else np.random.default_rng())
                try:
                    self.sites[who].call(
                        "POST", f"/api/incidents/{i['id']}/forecasts", {"question": question} | forecast_rows(paths)
                    )
                except Rejected as e:
                    if e.status != 409:  # 409: it was answered in the meantime
                        raise
                self.sent.add((i["id"], question, who))
            say(f"incident {i['id']}: {len(todo)} forecasts sent")

    def run(self):
        say(f"mining as {', '.join(self.wallets)}")
        last = 0.0
        while True:
            for job, due in ((self.incidents, True), (self.rounds, time.time() - last > 60)):
                if not due:
                    continue
                try:
                    if job == self.rounds:
                        last = time.time()
                    job()
                except Exception as e:  # noqa: BLE001 - a service outlives any single failure, and says what it was
                    say(f"{job.__name__} failed and will be tried again: {type(e).__name__}: {e}")
            time.sleep(10)
