"""One failure must not stop anything else: these programs run for weeks with nobody watching."""

import datetime as dt
import subprocess
import sys
import time

import numpy as np
import pytest
from conftest import DAYS

from newel import answer, beacon, currents, miner, validator
from newel.chain import ChainError
from newel.clock import iso, now
from newel.net import Unavailable
from newel.paths import HOURS

PLACE = {"lat": 13.1, "lon": -59.4, "label": "Needham’s Point"}


def question(id_, at="2026-12-24T11:00Z"):
    asked = iso(time.time() / 3600 - 1)
    return {"id": id_, "asked": asked, "sightings": [{"lat": 13, "lon": -59, "at": at}], "place": PLACE}


@pytest.fixture
def calm(monkeypatch):
    """No ocean model and no network: whatever is asked about stays where it is."""
    still = {"free": np.zeros((2, HOURS + 1))}

    def lines(sightings):
        dt.datetime.fromisoformat(sightings[0]["at"])  # a time that can't be read fails here, as in production
        return still, 494_000

    monkeypatch.setattr(answer, "middle_lines", lines)
    monkeypatch.setattr(miner, "middle_lines", lines)


def test_a_question_that_fails_does_not_hold_up_the_next_one(world, calm, monkeypatch, capsys):
    asked, told = [question("bad", at="24 Dec 2026 11:00"), question("fine")], []

    def call(method, path, body=b"", waits=()):
        if path == "/api/work":
            return {"now": now().isoformat(), "incidents": [q | {"forecasts": []} for q in asked]}
        told.append(path)

    monkeypatch.setattr(world.validator.site, "call", call)
    for site in world.miners.sites.values():
        monkeypatch.setattr(site, "call", call)
    world.validator.reply()
    world.miners.incidents()
    assert told == ["/api/answers/fine"] + ["/api/incidents/fine/forecasts"] * 4
    said = capsys.readouterr().out
    assert "decide bad failed" in said and "predict bad failed" in said


def test_a_miner_that_fails_does_not_hold_up_the_others(world, monkeypatch):
    v, post = world.validator, world.chain.post

    def refuse(wallet, text):
        if wallet is world.wallets["good"]:
            raise ChainError("the fingerprint wasn't accepted")
        post(wallet, text)

    world.t0 = int(time.time() // 3600) - 2
    world.opens = beacon.number_at(now() + dt.timedelta(hours=1))
    v.open(world.t0, world.t0 + 2, world.t0 + 3)
    monkeypatch.setattr(world.chain, "post", refuse)
    world.miners.rounds()

    def came():
        day = v.store.all()[-1]["id"]
        return {who for who in world.miners.wallets if (day, world.key[who]) in world.store["files"]}

    assert came() == {"simple", "copier", "gambler"}
    monkeypatch.setattr(world.chain, "post", post)
    world.miners.rounds()
    assert came() == set(world.miners.wallets)


def test_a_round_that_cannot_be_graded_holds_up_only_later_grading(world, monkeypatch):
    v, did = world.validator, []
    hour = time.time() / 3600
    old = {"state": "drifting", "start": iso(hour - 100), "closes": iso(hour - 97)}
    for day in DAYS[:2]:
        v.store.save({"id": day, **old})
    v.store.save({"id": DAYS[2], "state": "open", "start": iso(hour - 2), "closes": iso(hour + 0.5)})

    def grade(doc):
        did.append(f"grade {doc['id']}")
        raise Unavailable("NOAA doesn't answer")

    monkeypatch.setattr(v, "grade", grade)
    monkeypatch.setattr(v, "seal", lambda doc: did.append(f"seal {doc['id']}"))
    monkeypatch.setattr(v, "weigh", lambda: did.append("weigh"))
    monkeypatch.setattr(v, "due", lambda: None)
    assert v.step() is False
    assert did == [f"grade {DAYS[0]}", f"seal {DAYS[2]}", "weigh"]


@pytest.mark.parametrize("down", ["introduce", "open"])
def test_nothing_waits_for_a_site_or_a_feed_that_is_down(world, monkeypatch, down):
    v, did = world.validator, []

    def cut(*_):
        raise Unavailable("no network")

    v.store.save({"id": DAYS[0], "state": "sealed", "closes": iso(time.time() / 3600 - 1)})
    for name in ("introduce", "open", "reveal", "weigh"):
        monkeypatch.setattr(v, name, cut if name == down else lambda *_, name=name: did.append(name))
    monkeypatch.setattr(v, "due", lambda: "open")
    assert v.step() is False
    assert did == [n for n in ("introduce", "open", "reveal", "weigh") if n != down]


def test_a_program_that_hangs_shows_where_and_ends():
    code = """
import threading, time
from newel import service
service.HANGS_AFTER_S = 1
def stuck(): time.sleep(60)
def fine(): pass
threading.Thread(target=service.forever, args=(fine, 0.1), daemon=True).start()
service.forever(stuck, 0.1)
"""
    began = time.time()
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30)
    assert done.returncode == 1 and time.time() - began < 15
    assert "in stuck" in done.stderr


def test_an_object_carried_past_a_pole_has_no_position(monkeypatch):
    """A missing minus sign makes it look 6,000 km in 12 hours fast. The ocean model refuses such places."""
    asked = []

    def current(positions, hour):
        asked.extend(positions)
        return np.zeros((len(positions), 2))

    monkeypatch.setattr(currents, "mean_current", current)
    path = currents.advect(np.array([[28.6, -16.9], [13.0, -59.0]]), 494_000, 3, extra=np.array([[265.0, 0], [0, 0]]))
    assert max(abs(lat) for lat, _ in asked) <= 90
    assert np.isnan(path[0, -1]).all() and path[1, -1].tolist() == [13.0, -59.0]


def test_the_programs_name_what_failed(capsys):
    def reveal(doc):
        raise validator.Rejected(404, "no such file")

    assert validator.attempt(reveal, {"id": "2026-12-24"}) is False
    assert "reveal 2026-12-24 failed and will be tried again: Rejected: 404: no such file" in capsys.readouterr().out


@pytest.mark.parametrize("state", ["open", "drifting", "graded"])
def test_what_the_site_missed_is_told_again(world, monkeypatch, state):
    """The site can't be reached just when a round changes. It must hear of it as soon as it is back."""
    v, call = world.validator, world.validator.site.call
    hour = time.time() / 3600
    doc = {"id": DAYS[0], "state": state, "start": iso(hour - 2), "closes": iso(hour + 0.5), "buoys": [], "miners": []}
    down = True

    def patchy(method, path, body=b"", waits=()):
        if down:
            raise Unavailable("no network")
        return call(method, path, body)

    monkeypatch.setattr(v.site, "call", patchy)
    for name in ("introduce", "seal", "weigh", "confirm"):
        monkeypatch.setattr(v, name, lambda *_: None)
    monkeypatch.setattr(v, "due", lambda: None)
    v.store.save(doc)
    with pytest.raises(Unavailable):
        v.publish(doc)
    assert v.step() is False and not world.store["rounds"]
    down = False
    assert v.step() is True
    assert world.store["rounds"][DAYS[0]]["state"] == state


@pytest.mark.parametrize(
    ("site", "here", "after"), [("open", "drifting", "drifting"), ("graded", "drifting", "graded")]
)
def test_after_a_restart_the_site_hears_what_it_missed(world, monkeypatch, site, here, after):
    """And a computer that is behind the site doesn't take its record back."""
    v = world.validator
    hour = time.time() / 3600
    old, new = (
        {"id": DAYS[0], "state": s, "start": iso(hour - 2), "closes": iso(hour - 1), "buoys": [], "miners": []}
        for s in (site, here)
    )
    v.publish(old)
    v.store.save(new)  # it stopped between the two
    v.recover()
    for name in ("introduce", "weigh", "confirm"):
        monkeypatch.setattr(v, name, lambda *_: None)
    monkeypatch.setattr(v, "due", lambda: None)
    v.step()
    assert world.store["rounds"][DAYS[0]]["state"] == after
