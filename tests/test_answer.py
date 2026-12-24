"""F6: what an officer is told. On the archive's 400 real buoys, with the forecasts that the miners would send."""

import numpy as np
import pytest

from newel import answer
from newel.clock import hours, iso
from newel.geo import to_degrees
from newel.miners import incident_paths
from newel.paths import along, first_crossing
from newel.promise import load_margins

T0 = hours("2026-12-20T12:00Z")
SHARES = {"good": 0.6, "simple": 0.4}
MARGINS = load_margins("m1")


class Sea:
    """Any of the archive's buoys as an object that somebody saw, with a place in the direction it moves."""

    def __init__(self, archive, patch):
        self.a, self.lines = archive, {}
        patch.setattr(answer, "middle_lines", lambda sightings: (self.lines, T0))

    def ask(self, i, sightings=2, km=25.0, sent=SHARES, **wrong):
        """The answer about buoy i, seen once or twice, for a place `km` straight ahead of it."""
        a, (lat, lon) = self.a, self.a.start[i]
        names = {"free": "free"} | ({"drift": "drift", "good": "good", "nudged": "seen6"} if sightings == 2 else {})
        self.lines = {n: a.centre[c][i] for n, c in names.items()} | wrong
        ahead = a.drift[i] / np.linalg.norm(a.drift[i]) * km
        there, before = (to_degrees(n, e, lat, lon) for n, e in (ahead, a.past[i, :, 0]))
        seen = [{"lat": lat, "lon": lon, "at": iso(T0)}]
        if sightings == 2:
            seen.append({"lat": float(before[0]), "lon": float(before[1]), "at": iso(T0 - 24)})
        paths = {who: incident_paths(who, self.lines, MARGINS["spread_km"]) for who in sent}
        return answer.answer(seen, {"lat": float(there[0]), "lon": float(there[1])}, paths, SHARES, MARGINS)


@pytest.fixture
def sea(archive, monkeypatch):
    return Sea(archive, monkeypatch)


def time_given(said):
    return hours(said["until"]) - T0 if said["until"] else None


def calm(sea):
    """A buoy that gets a deadline with one sighting as well as with two."""
    return next(i for i in range(400) if {sea.ask(i, n)["kind"] for n in (1, 2)} == {"deadline"})


@pytest.mark.parametrize("sightings", [1, 2])
def test_act_now_when_the_place_is_under_15_km_away(sea, sightings):
    i = calm(sea)
    near, far = sea.ask(i, sightings, km=14.9), sea.ask(i, sightings, km=15.1)
    assert (near["kind"], near["until"]) == ("act_now", None)
    assert near["refusal"] == {"reason": "near", "km": 14.9}
    assert far["kind"] == "deadline" and far["refusal"] is None


def test_act_now_when_the_forecasts_disagree(sea):
    """The limit is the distance between the forecasts' ends after 72 hours, whatever the miners themselves say."""
    i = calm(sea)
    sea.ask(i)
    good = sea.lines["good"]
    away = np.outer([1, 0], np.arange(73)) / 72  # 1 km after 72 hours

    def apart(km):
        """Three forecasts, one of them `km` from the two others: the root mean square from their middle."""
        return sea.ask(i, free=good, drift=good + away * km * 3 / np.sqrt(2))

    limit = MARGINS["silent_apart_km"]
    assert apart(limit - 0.5)["kind"] == "deadline"
    said = apart(limit + 0.5)
    assert (said["kind"], said["until"]) == ("act_now", None)
    assert said["refusal"] == {"reason": "disagree", "km": round(limit + 0.5)}


def test_act_now_when_one_sighting_is_in_fast_water(sea):
    i, limit = calm(sea), MARGINS["silent_fast_km"]
    north = np.outer([1, 0], np.arange(73)) / 72  # 1 km after 72 hours
    assert sea.ask(i, 1, free=north * (limit - 1))["kind"] != "act_now"
    said = sea.ask(i, 1, free=north * (limit + 1))
    assert (said["kind"], said["until"], said["refusal"]["reason"]) == ("act_now", None, "fast")


def test_no_time_ever_comes_with_a_reason_to_act_now(sea):
    """Over all 400 buoys: a time or a reason, never both and never neither."""
    kinds = {}
    for i in range(400):
        for n in (1, 2):
            said = sea.ask(i, n)
            assert (said["until"] is None) == (said["refusal"] is not None) == (said["kind"] == "act_now"), said
            kinds[said["kind"]] = kinds.get(said["kind"], 0) + 1
    assert min(kinds.get(k, 0) for k in ("act_now", "deadline", "not_before")) > 10, kinds


@pytest.mark.parametrize("km", [15.1, 25, 40])
def test_one_sighting_says_so_and_promises_less_than_two(sea, km):
    one, two = [], []
    for i in range(400):
        a, b = sea.ask(i, 1, km), sea.ask(i, 2, km)
        assert (a["basis"], b["basis"]) == ("one sighting", "two sightings")
        if a["until"] and b["until"]:
            one.append(time_given(a))
            two.append(time_given(b))
    assert len(one) > 200
    assert np.mean(one) < np.mean(two) - 1, (np.mean(one), np.mean(two))


def test_the_same_question_gets_the_same_answer(sea):
    """With paths drawn at random it typically moved by 2.6 hours, and one in eight sometimes became "not before"."""
    for i in range(0, 400, 10):
        for sent in (SHARES, {}):
            a, b = sea.ask(i, sent=sent), sea.ask(i, sent=sent)
            assert (a["kind"], a["until"], a["paths"]) == (b["kind"], b["until"], b["paths"])


@pytest.mark.parametrize("sightings", [1, 2])
@pytest.mark.parametrize("km", [15.1, 25, 40])
def test_nine_in_ten_real_buoys_arrive_after_the_time_given(sea, archive, km, sightings):
    """Counted over the buoys that did cross the line and got a time, on currents from past days."""
    held = []
    for i in range(400):
        said = sea.ask(i, sightings, km)
        ahead = np.degrees(np.arctan2(*archive.drift[i][::-1]))
        came = float(first_crossing(along(archive.truth[i], ahead), km))
        if said["until"] and came <= 72:
            held.append(came >= time_given(said) - 1 / 60)  # times are given to the minute
    assert len(held) > 90
    assert np.mean(held) >= 0.9, (sum(held), len(held))


def test_without_paid_miners_the_free_model_answers_and_says_so(sea):
    i = calm(sea)
    paid, alone = sea.ask(i), sea.ask(i, sent={})
    assert (paid["source"], paid["miners"], len(paid["paths"]["weights"])) == ("miners", 2, 40)
    assert (alone["source"], alone["miners"], len(alone["paths"]["weights"])) == ("standard model only", 0, 20)
    unpaid = sea.ask(i, sent={"copier": 1, "gambler": 1})  # sent something, but have no weight
    assert (unpaid["source"], unpaid["miners"]) == ("standard model only", 0)


def test_no_ocean_data_gives_no_time(sea):
    said = sea.ask(0, 1, free=np.full((2, 73), np.nan))
    assert (said["kind"], said["until"], said["paths"]) == ("no_data", None, None)


@pytest.mark.parametrize(
    "rows",
    [
        None,
        {},
        {"north": [[0] * 25] * 20},
        {"north": [[0] * 25] * 19, "east": [[0] * 25] * 19},
        {"north": [[0] * 24] * 20, "east": [[0] * 24] * 20},
        {"north": [["x"] * 25] * 20, "east": [[0] * 25] * 20},
        {"north": [[float("nan")] * 25] * 20, "east": [[0] * 25] * 20},
        {"north": [[3000] * 25] * 20, "east": [[0] * 25] * 20},
    ],
)
def test_paths_that_make_no_sense_are_left_out(rows):
    assert answer.read_rows(rows) is None


def test_paths_survive_the_trip_to_the_website(archive):
    paths = incident_paths("good", {"good": archive.centre["good"][3]}, MARGINS["spread_km"])
    back = answer.read_rows(answer.forecast_rows(paths))
    assert np.abs(back - paths).max() < 0.6  # rounded to 0.1 km, and straight between every third hour
