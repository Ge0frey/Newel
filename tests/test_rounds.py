"""F1, F3, F4, F8: three whole rounds, from the draw to the weights, and the check anyone can run."""

import datetime as dt
import time

import numpy as np
import pytest
from conftest import DAYS

from newel import forecast, miner, rescore, rounds, sealed, validator
from newel.buoys import draw
from newel.chain import ChainError
from newel.clock import iso
from newel.net import Unavailable


def check(world, doc, files=None, **kw):
    said = []
    get = (lambda k: files[k]) if files else (lambda k: world.store["files"][doc["id"], k])
    code = rescore.live(doc, get, world.chain, read=world.feed, random=world.random, out=said.append, **kw)
    return code, "\n".join(said)


def test_the_same_buoys_are_drawn_again_from_the_random_number(three_rounds):
    for _, doc in three_rounds.docs:
        asked = doc["question"]
        assert len(asked["buoys"]) == 50
        assert draw(asked["reporting"], asked["random"], 50) == [b["id"] for b in asked["buoys"]]


def test_a_buoy_that_reports_late_changes_one_place_at_most(three_rounds):
    asked = three_rounds.docs[0][1]["question"]
    drawn = [b["id"] for b in asked["buoys"]]
    without = draw([b for b in asked["reporting"] if b != drawn[7]], asked["random"], 50)
    assert len(set(drawn) - set(without)) == 1
    assert len(set(draw([*asked["reporting"], "late"], asked["random"], 50)) & set(drawn)) >= 49


def test_after_three_rounds_only_honest_miners_have_weight(three_rounds):
    v = three_rounds.key
    row = three_rounds.chain.weights(v["validator"])
    assert set(row) == {v["good"], v["simple"]}
    assert row[v["good"]] > row[v["simple"]] > 0
    assert sum(row.values()) == pytest.approx(1)
    cards = {c["name"]: c for c in three_rounds.store["miners"]["ranking"]["miners"]}
    assert cards["Copier"]["cheat"] and cards["Gambler"]["cheat"]
    assert cards["Copier"]["share"] == cards["Gambler"]["share"] == 0
    assert all(c["team"] and len(c["gains"]) == 3 for c in cards.values())


def test_the_ranking_is_what_the_rounds_published(three_rounds):
    """F9.1: the miners page is filled from this list alone."""
    graded = [doc for _, doc in three_rounds.docs]
    ranking = three_rounds.store["miners"]["ranking"]
    assert ranking["rounds"] == [doc["id"] for doc in graded]
    told = [{m["hotkey"]: m for m in doc["miners"]} for doc in graded]
    for card in ranking["miners"]:
        assert card["gains"] == [t[card["hotkey"]]["gain"] for t in told]
        assert card["gains"] == told[-1][card["hotkey"]]["gains"]
        assert card["share"] == told[-1][card["hotkey"]]["weight"]
        assert card["share"] == pytest.approx(
            three_rounds.chain.weights(graded[-1]["validator"]).get(card["hotkey"], 0)
        )
    assert [card["name"] for card in ranking["miners"]] == [
        "Good",
        "Simple",
        "Copier",
        "Gambler",
    ]  # the last two earn 0
    shares = [card["share"] for card in ranking["miners"]]
    assert shares[0] > shares[1] > shares[2] == shares[3] == 0


def test_every_file_of_a_round_shows_its_fingerprint_before_the_buoys_have_drifted(three_rounds):
    """The free model's file too: until a miner has earned a share, the promises rest on it."""
    for drifting, graded in three_rounds.docs:
        files = {
            k: sealed.fingerprint(f) for (day, k), f in three_rounds.store["files"].items() if day == drifting["id"]
        }
        shown = {m["hotkey"]: m["fingerprint"] for m in drifting["miners"]}
        assert files == shown | {drifting["validator"]: drifting["free"]["fingerprint"]}
        assert graded["free"] == drifting["free"]


def test_the_site_opens_with_the_kept_promise_in_the_middle(three_rounds):
    told, doc = three_rounds.store["miners"]["ranking"], three_rounds.docs[2][1]
    assert told["shown"]["round"]["id"] == doc["id"] and told["block"] == doc["weights_block"]
    [buoy] = told["shown"]["round"]["buoys"]
    kept = [b["promises"]["25"] for b in doc["buoys"] if b["promises"]["25"]["state"] == "kept"]
    spare = sorted(p["crossed"] - p["promised"] for p in kept)
    mine = buoy["promises"]["25"]
    assert mine["state"] == "kept" and mine["crossed"] - mine["promised"] == pytest.approx(spare[len(spare) // 2])
    for card in told["miners"]:
        assert np.shape(card["sample"]["paths"]["along"]) == (20, 25)
        assert 0 < card["sample"]["promised"] <= 72
    assert doc["shares"].keys() == {three_rounds.key["good"]}  # after two rounds Simple was still under the floor


def test_ten_replayed_crossings_match_the_buoys_reported_positions(three_rounds):
    """Worked out from the raw positions with plain spherical trigonometry, sharing no code with the validator."""

    def ahead(start, here, course):
        """Km travelled along the course, by great circles."""
        a, b, c, d = np.radians([*start, *here])
        far = 2 * np.arcsin(np.sqrt(np.sin((c - a) / 2) ** 2 + np.cos(a) * np.cos(c) * np.sin((d - b) / 2) ** 2))
        way = np.arctan2(np.sin(d - b) * np.cos(c), np.cos(a) * np.sin(c) - np.sin(a) * np.cos(c) * np.cos(d - b))
        return 6371.0088 * far * np.cos(way - np.radians(course))

    asked = three_rounds.docs[2][1]
    past = {b["id"]: b["past"][-1] for b in asked["question"]["buoys"]}
    arrived = [b for b in asked["buoys"] if b["positions"] and b["promises"]["25"]["crossed"]][:10]
    assert len(arrived) == 10
    for b in arrived:
        km = [ahead(past[b["id"]], here, b["bearing"]) for here in b["positions"]]
        for d in ("15", "25"):
            i = next(i for i, x in enumerate(km) if x >= int(d))
            hour = i - 1 + (int(d) - km[i - 1]) / (km[i] - km[i - 1])
            assert b["promises"][d]["crossed"] == pytest.approx(hour, abs=0.15), b["id"]


def test_the_copier_equals_the_free_model_exactly(three_rounds):
    for _, doc in three_rounds.docs:
        assert next(m for m in doc["miners"] if m["name"] == "Copier")["gain"] == 0


def test_promises_are_public_before_the_buoys_have_drifted_and_never_change(three_rounds):
    for before, after in three_rounds.docs:
        assert before["state"] == "drifting"
        for a, b in zip(before["buoys"], after["buoys"], strict=True):
            for d, p in a["promises"].items():
                assert p["state"] in ("waiting", "silent") and p["crossed"] is None
                assert p["promised"] == b["promises"][d]["promised"]


def test_the_first_round_rests_on_the_free_model_and_later_ones_on_paid_miners(three_rounds):
    paid = [0]
    for _, doc in three_rounds.docs:
        assert {len(b["paths"]["along"]) for b in doc["buoys"]} == {20 * max(paid[-1], 1)}
        paid.append(sum(m["weight"] > 0 for m in doc["miners"]))
    assert paid[-1] == 2


def test_crossings_follow_from_the_published_positions(three_rounds):
    """F5.2: worked out here from latitude and longitude alone. At the published hour the buoy is on the line, and it
    hasn't been past it before."""
    seen = 0
    for _, doc in three_rounds.docs:
        for b in doc["buoys"]:
            p = np.radians(np.array(b["positions"]))
            north, east = 6371 * (p[:, 0] - p[0, 0]), 6371 * (np.unwrap(p[:, 1]) - p[0, 1]) * np.cos(p[0, 0])
            a = np.radians(b["bearing"])
            ahead = north * np.cos(a) + east * np.sin(a)
            for km, told in b["promises"].items():
                if told["crossed"] is not None:
                    seen += 1
                    assert np.interp(told["crossed"], np.arange(73), ahead) == pytest.approx(int(km), abs=0.15)
                    assert ahead[: int(told["crossed"]) + 1].max() < int(km) + 0.15
    assert seen >= 100


def test_a_graded_round_can_be_checked_from_public_data(three_rounds):
    for _, doc in three_rounds.docs:
        code, said = check(three_rounds, doc)
        assert code == rescore.MATCHES, said
        assert "matches the chain" in said


def test_a_round_whose_weights_are_still_on_their_way_is_early_not_wrong(three_rounds):
    doc = {k: v for k, v in three_rounds.docs[2][1].items() if k != "weights_block"}
    code, said = check(three_rounds, doc)
    assert code == rescore.TOO_EARLY
    assert "not on the chain yet" in said and "does not match" not in said


def test_rounds_that_are_ready_together_each_get_their_own_weights(world, monkeypatch):
    v, chain, order = world.validator, world.chain, []

    def grade(doc):
        order.append(doc["id"])
        v.store.save({**doc, "state": "graded", "graded": iso(time.time() / 3600), "miners": []})
        v.weighed = 0

    for name, does in {
        "due": lambda: None,
        "grade": grade,
        "publish": lambda d: None,
        "introduce": lambda: None,
    }.items():
        monkeypatch.setattr(v, name, does)
    for day in DAYS[:2]:
        v.store.save({"id": day, "state": "drifting", "start": f"{day}T06:00Z", "closes": f"{day}T09:00Z"})
    revealed = chain.weights
    chain.weights = lambda *_: {}  # sent, but the chain doesn't show them yet
    v.step()
    v.step()
    assert order == [DAYS[0]]  # the second round waits
    chain.weights = revealed
    v.step()
    assert "weights_block" in v.store.all()[0] and order == [DAYS[0]]
    v.step()
    first, second = v.store.all()
    assert order == list(DAYS[:2]) and first["weights_block"] < second["weights_block"]


def test_a_lost_connection_costs_no_miner_its_round(world, monkeypatch):
    """The validator can't fetch the key: the round stays as it was, and is tried again."""
    v = world.validator

    def cut(*_):
        raise Unavailable("no network")

    sent = {}
    monkeypatch.setattr(sealed, "unlock", cut)
    monkeypatch.setattr(world.chain, "posted", lambda hotkey, block=None: (sent[hotkey], 1))
    v.open(world.t0 or 494_000, None, None)
    doc = v.store.all()[-1]
    for name in ("good", "simple"):
        file = b"locked by " + name.encode()
        world.store["files"][doc["id"], world.key[name]] = file
        sent[world.key[name]] = sealed.note(doc["id"], file)
    before = {**doc, "state": "sealed"}
    v.store.save(before)
    with pytest.raises(Unavailable):
        v.reveal(before)
    assert v.store.all()[-1] == before


def test_one_changed_byte_is_found_and_named(three_rounds):
    doc = three_rounds.docs[2][1]
    files = {k: f for (day, k), f in three_rounds.store["files"].items() if day == doc["id"]}
    good = three_rounds.key["good"]
    files[good] = files[good][:5000] + bytes([files[good][5000] ^ 1]) + files[good][5001:]
    code, said = check(three_rounds, doc, files)
    assert code == rescore.DIFFERS
    assert "Good" in said and "CHANGED" in said


def test_reports_that_reach_noaa_after_the_grading_are_told_from_changed_positions(world, monkeypatch):
    """On testnet a buoy's last reports came in after its round was graded, and moved its last hour by 1 km."""
    slow = {}

    def early(start, end):
        """The feed at the grading: one of the drawn buoys has no report after hour 71, one misses hours 30 and 31."""
        feed, t0 = world.feed(start, end), world.t0
        if end - start == 80:
            asked = [b["id"] for b in world.validator.store.all()[-1]["question"]["buoys"]]
            km = {b: rescore.km_apart(feed[b][1:, 1:], feed[b][:-1, 1:]) for b in asked}
            slow["end"] = max(asked, key=lambda b: km[b][-1])
            slow["gap"] = max((b for b in asked if b != slow["end"]), key=lambda b: km[b][23 + 31])
            hour = {b: feed[b][:, 0] - t0 for b in slow.values()}
            feed[slow["end"]] = feed[slow["end"]][hour[slow["end"]] < 72]
            feed[slow["gap"]] = feed[slow["gap"]][~np.isin(hour[slow["gap"]], (30, 31))]
        return feed

    monkeypatch.setattr(validator, "read_feed", early)
    _, doc = world.play(DAYS[0])
    code, said = check(world, doc)
    assert code == rescore.MATCHES, said
    assert "50 of 50 buoys where NOAA has them" in said
    assert f"{slow['end']}: NOAA got a report after the grading. It moves hour 72 by" in said
    assert f"{slow['gap']}: NOAA got a report after the grading. It moves hour 3" in said

    for name, hour in (("end", 72), ("gap", 30), ("end", 40)):  # no missing report explains these
        buoy = next(b for b in doc["buoys"] if b["id"] == slow[name])
        true = buoy["positions"][hour][0]
        buoy["positions"][hour][0] += 0.02  # 2 km
        code, said = check(world, doc)
        assert code == rescore.DIFFERS and "positions: 49 of 50" in said.split("does not match:")[1], said
        assert f"NOAA now differs for {slow[name]}" in said
        buoy["positions"][hour][0] = true


@pytest.mark.parametrize(
    ("what", "named"),
    [
        ("gain", "published"),
        ("crowd", "payment shared by 1, published 2"),
        ("weight", "weights: Good"),
        ("buoys", "buoys: 49 of 50"),
        ("question", "question: was CHANGED"),
        ("promise", "promises: 149 of 150"),
        ("random", "random number: is NOT"),
    ],
)
def test_a_validator_that_lies_is_caught(three_rounds, what, named):
    import copy

    doc = copy.deepcopy(three_rounds.docs[2][1])
    if what == "gain":
        doc["miners"][0]["gain"] += 0.05
    elif what == "crowd":
        doc["miners"][0]["crowd"] = 2
    elif what == "weight":
        three_rounds.chain.rows.append((10**6, doc["validator"], {three_rounds.key["gambler"]: 1.0}))
        doc["weights_block"] = 10**6
    elif what == "buoys":
        doc["question"]["buoys"][0] = {**doc["question"]["buoys"][0], "id": "b999"}
    elif what == "question":
        doc["question"]["buoys"][0]["past"][-1][0] += 0.2
    elif what == "promise":
        doc["buoys"][0]["promises"]["25"] = {"state": "kept", "promised": 1.0, "crossed": 2.0, "widen": 1}
    else:
        doc["question"]["random"] = "ab" * 32
    code, said = check(three_rounds, doc)
    if what == "weight":
        three_rounds.chain.rows.pop()
    assert code == rescore.DIFFERS
    assert named in said.split("does not match:")[1], said


def test_a_new_computer_takes_over_in_the_middle_of_a_round(world, tmp_path):
    """The store is lost twice: before the cutoff, and again once the round is graded."""

    def move(w, doc=None):
        w.validator.store = validator.Store(tmp_path / f"{time.time()}.sqlite")
        w.validator.recover()

    _, doc = world.play(DAYS[0], move)
    assert doc["state"] == "graded" and [m["note"] for m in doc["miners"]] == [None] * 4
    assert check(world, doc)[0] == rescore.MATCHES
    before = world.validator.store.all(), world.validator.shares()
    move(world)
    assert (world.validator.store.all(), world.validator.shares()) == before


def test_weights_that_come_too_soon_are_tried_again_later(world, monkeypatch):
    """The chain takes one update per 100 blocks. The rest of the validator's work must not wait for that."""
    v, tries, confirmed = world.validator, [], []

    def refuse(*_):
        tries.append(1)
        raise ChainError("the rate limit is 100 blocks")

    monkeypatch.setattr(world.chain, "set_weights", refuse)
    monkeypatch.setattr(v, "due", lambda: None)
    monkeypatch.setattr(v, "confirm", lambda: confirmed.append(1))
    v.step()
    v.step()
    assert len(tries) == 1 and len(confirmed) == 2
    v.weighed -= validator.WEIGHTS_AGAIN_S
    v.step()
    assert len(tries) == 2


def test_files_that_break_the_rules_count_as_missing(world):
    """A file whose fingerprint isn't on the chain, and someone else's file handed in as one's own."""

    def mischief(w, doc):
        files, day = w.store["files"], doc["id"]
        files[day, w.key["simple"]] = files[day, w.key["simple"]] + b"x"
        stolen = files[day, w.key["good"]]
        files[day, w.key["copier"]] = stolen
        w.chain.post(w.wallets["copier"], sealed.note(day, stolen))
        del files[day, w.key["gambler"]]

    _, doc = world.play(DAYS[0], mischief)
    by = {m["name"]: m for m in doc["miners"]}
    assert set(by) == {"Good", "Simple", "Copier"}
    assert "chain" in by["Simple"]["note"] and by["Simple"]["gain"] is None
    assert "handed in by" in by["Copier"]["note"] and by["Copier"]["gain"] is None
    assert by["Good"]["gain"] > 0
    assert check(world, doc)[0] == rescore.MATCHES


def test_two_accounts_with_one_model_split_a_payment_in_a_whole_round(world):
    """The second account draws its own offsets and hands in on time, like anyone else."""

    def twin(w, doc):
        day, ids, closes = doc["id"], rounds.ids(doc["question"]), dt.datetime.fromtimestamp(0, dt.UTC)
        _, lines = forecast.outlook(rounds.tracks(doc["question"]), w.t0)
        paths = miner.round_paths("good", lines, w.miners.spread, None, None)
        locked = sealed.lock(sealed.pack(day, w.key["simple"], ids, paths), closes)
        w.store["files"][day, w.key["simple"]] = locked
        w.chain.post(w.wallets["simple"], sealed.note(day, locked))

    _, doc = world.play(DAYS[0], twin)
    by = {m["name"]: m for m in doc["miners"]}
    assert by["Good"]["fingerprint"] != by["Simple"]["fingerprint"]
    assert {n: (m["crowd"], m["crowds"]) for n, m in by.items()} == {
        "Good": (2, [2]), "Simple": (2, [2]), "Copier": (1, [1]), "Gambler": (1, [1]),
    }  # fmt: skip
    code, said = check(world, doc)
    assert code == rescore.MATCHES and said.count("payment shared by 2 near-copies") == 2, said
    cards = {c["name"]: c["crowd"] for c in world.store["miners"]["ranking"]["miners"]}
    assert cards == {"Good": 2, "Simple": 2, "Copier": 1, "Gambler": 1}


def test_when_nobody_beats_the_free_model_the_owner_gets_all_the_weight(world):
    def only_cheats(w, doc):
        for who in ("good", "simple"):
            del w.store["files"][doc["id"], w.key[who]]

    _, doc = world.play(DAYS[0], only_cheats)
    assert world.chain.weights(world.key["validator"]) == {world.key["validator"]: 1.0}
    assert check(world, doc)[0] == rescore.MATCHES
