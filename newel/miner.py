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
from .service import attempt, forever, say
from .site import Rejected


class Miners:
    def __init__(self, chain, wallets, sites, folder):
        """wallets and sites: {name in MINERS: its wallet, its signed line to the website}."""
        self.chain, self.wallets, self.sites, self.folder = chain, wallets, sites, Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.any = next(iter(sites.values()))
        self.spread = load_margins("m1")["spread_km"]
        self.sent = set()
        self.looked = 0.0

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
                attempt(self.hand_in, asked, who, lines, closes)

    def hand_in(self, asked, who, lines, closes):
        file = self.folder / f"{asked['id']}-{who}.locked"
        if not file.exists():
            paths = round_paths(who, lines, self.spread, rounds.public_rng(asked), np.random.default_rng())
            hotkey = self.wallets[who].hotkey.ss58_address
            file.write_bytes(sealed.lock(sealed.pack(asked["id"], hotkey, rounds.ids(asked), paths), closes))
        locked = file.read_bytes()
        self.chain.post(self.wallets[who], sealed.note(asked["id"], locked))
        self.sites[who].call("POST", f"/api/rounds/{asked['id']}/files", locked)
        file.with_suffix(".sent").touch()
        say(f"round {asked['id']}: {who} handed in {sealed.fingerprint(locked)[:12]}…")

    def incidents(self):
        for i in self.any.call("GET", "/api/work", waits=(2,))["incidents"]:
            attempt(self.predict, i)

    def predict(self, i):
        """Send every miner's paths for one question."""
        question = len(i["sightings"])
        todo = [who for who in self.wallets if (i["id"], question, who) not in self.sent]
        if not todo:
            return
        lines, _ = middle_lines(i["sightings"])
        if not all(np.isfinite(line).all() for line in lines.values()):
            self.sent |= {(i["id"], question, who) for who in todo}  # no ocean data there: nothing to say
            return
        for who in todo:
            paths = incident_paths(who, lines, self.spread)
            try:
                self.sites[who].call(
                    "POST", f"/api/incidents/{i['id']}/forecasts", {"question": question} | forecast_rows(paths)
                )
            except Rejected as e:
                if e.status != 409:  # 409: it was answered in the meantime
                    raise
            self.sent.add((i["id"], question, who))
        say(f"incident {i['id']}: {len(todo)} forecasts sent")

    def look(self):
        """Questions first, and once a minute the open rounds."""
        attempt(self.incidents)
        if time.time() - self.looked > 60:
            self.looked = time.time()
            attempt(self.rounds)

    def run(self):
        say(f"mining as {', '.join(self.wallets)}")
        forever(self.look, 10)
