"""F3 on a real chain on this computer. Skipped unless one is running; scripts/localnet.py says how to start it."""

import secrets
import socket
import time
from types import SimpleNamespace

import pytest
from bittensor.keyfiles import Keypair

from newel.chain import Chain, ChainError
from newel.miners import MINERS
from newel.validator import Store, Validator


def running():
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", 9944)) == 0


pytestmark = pytest.mark.skipif(not running(), reason="no local chain on port 9944")


@pytest.fixture(scope="module")
def subnet():
    """A new subnet with the team's four miners: (its number, their wallets)."""
    import bittensor as bt

    name = f"//Newel test {secrets.token_hex(4)}"
    owner = Keypair.create_from_uri(name)
    keys = {n: Keypair.create_from_uri(f"{name}//{n}") for n in ("validator", *MINERS)}
    wallets = {n: SimpleNamespace(coldkey=owner, coldkeypub=owner, hotkey=k) for n, k in keys.items()}
    chain = bt.Subtensor("local")

    def do(intent, wallet):
        for _ in range(5):  # the chain now and then refuses a call that follows another one closely
            result = chain.execute(intent, wallet)
            if result.success:
                return
            time.sleep(3)
        raise AssertionError(result.message)

    do(bt.Transfer(dest_ss58=owner.ss58_address, amount_tao=5000), Keypair.create_from_uri("//Alice"))
    before = {getattr(s, "netuid", s) for s in chain.subnets.all()}
    do(bt.RegisterSubnet(), wallets["validator"])
    netuid = ({getattr(s, "netuid", s) for s in chain.subnets.all()} - before).pop()
    do(bt.StartCall(netuid=netuid), wallets["validator"])
    for who in MINERS:
        do(bt.BurnedRegister(netuid=netuid), wallets[who])
    return netuid, wallets


def graded(day, gains, key):
    return {
        "id": day,
        "state": "graded",
        "miners": [{"hotkey": key[n], "gain": g} for n, g in gains.items()],
        "buoys": [],
    }


def test_the_owner_gets_all_weight_until_a_miner_beats_the_free_model(subnet, tmp_path, monkeypatch):
    netuid, wallets = subnet
    key = {n: w.hotkey.ss58_address for n, w in wallets.items()}
    v = Validator(Chain("local", netuid), wallets["validator"], None, Store(tmp_path / "v.sqlite"), {})
    monkeypatch.setattr(v, "publish", lambda doc: None)
    monkeypatch.setattr(v, "introduce", lambda: None)

    def on_chain():
        """Sends the weights and waits until the chain shows them."""
        for job in (v.weigh, v.confirm):
            for _ in range(60):
                try:
                    if job() is not False:
                        break
                except ChainError as e:
                    # it now and then refuses a call that follows another one closely; the validator tries again too
                    if not any(s in str(e) for s in ("rate limit", "Retry", "The pool marked")):
                        raise
                time.sleep(2)
            else:
                raise AssertionError(f"{job.__name__} took too long")
        return v.chain.weights(key["validator"])

    # Good is ahead of the free model, but by less than the 2% that pay starts at
    v.store.save(graded("2026-12-01", {"good": 0.013, "simple": -0.02, "copier": 0.0, "gambler": -0.15}, key))
    assert on_chain() == {key["validator"]: 1}

    v.store.save(graded("2026-12-02", {"good": 0.60, "simple": 0.21, "copier": 0.0, "gambler": -0.15}, key))
    after = on_chain()
    assert set(after) == {key["good"], key["simple"]}
    assert after[key["good"]] == pytest.approx(
        0.613 / (0.613 + 0.19), abs=1e-3
    )  # their gains, added up over the rounds
