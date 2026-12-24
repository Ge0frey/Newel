"""One whole round on a chain that runs on this computer, in about six minutes. No wallet and no test TAO needed.

    docker run -d --rm --name newel-localnet -p 127.0.0.1:9944:9944 -p 127.0.0.1:9945:9945 \
        ghcr.io/raofoundation/subtensor-localnet:testnet
    npm start                                  (the website, with the validator's address below in .dev.vars)
    .venv/bin/python scripts/localnet.py       add --serve to keep answering incidents afterwards

The round starts on a past day, so its buoys have already drifted and it can be graded at once. That also means that a
miner could look up the result: such a round shows that the machinery works, not that anyone can forecast. The keys are
the chain's public development keys. Never use them anywhere else.
"""

import argparse
import datetime as dt
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import bittensor as bt
from bittensor.keyfiles import Keypair

from newel import rescore
from newel.chain import Chain, ChainError
from newel.clock import UTC, now
from newel.miner import Miners
from newel.miners import MINERS
from newel.service import say
from newel.site import Site
from newel.validator import Store, Validator

URL = "http://127.0.0.1:8787"
STATE = Path("var/localnet")
OWNER = Keypair.create_from_uri("//Newel")
KEYS = {
    n: SimpleNamespace(coldkey=OWNER, coldkeypub=OWNER, hotkey=Keypair.create_from_uri(f"//Newel//{n}"))
    for n in ("validator", *MINERS)
}


def must(send, what, tries=5):
    """The chain now and then refuses a call that follows another one closely, and takes it a block later."""
    for left in reversed(range(tries)):
        result = send()
        if result.success:
            return say(what)
        if left:
            time.sleep(3)
    raise SystemExit(f"{what}: {result.message}")


def subnet():
    """The number of the subnet these keys own on the local chain. Creates it, and registers the miners, if needed."""
    chain = bt.Subtensor("local")
    ours = KEYS["validator"].hotkey.ss58_address

    def join(netuid, there=()):
        for who in MINERS:
            if KEYS[who].hotkey.ss58_address not in there:
                must(lambda who=who: chain.execute(bt.BurnedRegister(netuid=netuid), KEYS[who]), f"{who} registered")
        return netuid

    for netuid in chain.subnets.all():
        netuid = getattr(netuid, "netuid", netuid)
        there = {n.hotkey: n.uid for n in chain.neurons.neurons(netuid)}
        if there.get(ours) == 0:
            return join(netuid, there)
    if STATE.exists():  # a new chain knows nothing of the rounds on an earlier one
        STATE.rename(STATE.with_name(f"localnet-until-{now():%Y%m%dT%H%M%S}"))
    before = {getattr(s, "netuid", s) for s in chain.subnets.all()}
    rich = Keypair.create_from_uri("//Alice")
    money = bt.Transfer(dest_ss58=OWNER.ss58_address, amount_tao=5000)
    must(lambda: chain.execute(money, rich), "test money sent")
    must(lambda: chain.execute(bt.RegisterSubnet(), KEYS["validator"]), "subnet created", tries=1)
    netuid = ({getattr(s, "netuid", s) for s in chain.subnets.all()} - before).pop()
    must(lambda: chain.execute(bt.StartCall(netuid=netuid), KEYS["validator"]), f"subnet {netuid} started")
    return join(netuid)


def patiently(job, wait=10, tries=30):
    """The chain accepts weights only every 100 blocks."""
    for _ in range(tries):
        try:
            return job()
        except ChainError as e:
            say(f"waiting: {e}")
            time.sleep(wait)
    raise SystemExit("gave up")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--days-ago", type=int, default=5, help="the day the round starts on, at least 4 days back")
    parser.add_argument("--serve", type=int, default=0, metavar="MINUTES", help="then answer incidents this long")
    args = parser.parse_args()
    me = KEYS["validator"].hotkey.ss58_address
    say(f"NEWEL_VALIDATOR_HOTKEY={me}")
    netuid = subnet()
    team = {KEYS[w].hotkey.ss58_address: w for w in MINERS}
    validator = Validator(
        Chain("local", netuid), KEYS["validator"], Site(URL, KEYS["validator"].hotkey, me),
        Store(STATE / f"validator-{netuid}.sqlite"), team,
    )  # fmt: skip
    miners = Miners(
        Chain("local", netuid), {w: KEYS[w] for w in MINERS}, {w: Site(URL, KEYS[w].hotkey, me) for w in MINERS},
        STATE / f"miners-{netuid}",
    )  # fmt: skip
    validator.introduce()

    start = (now() - dt.timedelta(days=args.days_ago)).replace(hour=6, minute=0, second=0, microsecond=0)
    name = start.date().isoformat()

    def this():
        return next((r for r in validator.store.all() if r["id"] == name), None)

    if any(r["id"] > name for r in validator.store.all()):
        raise SystemExit("this chain already has a later round. Rounds have to follow each other: use fewer --days-ago")
    if not this():
        closes = (now() + dt.timedelta(minutes=4)).replace(second=0, microsecond=0)
        validator.open(int(start.timestamp() // 3600), None, closes.timestamp() / 3600)
        mining = threading.Thread(target=miners.rounds)
        mining.start()
        validator.seal(this())
        mining.join()
        left = (closes - dt.datetime.now(UTC)).total_seconds() + 5
        say(f"every file is in; they open in {left:.0f} s")
        time.sleep(max(0, left))

        validator.reveal(this())
        validator.grade(this())
        patiently(validator.weigh)
        while not validator.confirm():
            time.sleep(3)
    code = rescore.main(name, URL, "local")

    end = time.time() + 60 * args.serve
    if args.serve:
        say(f"answering incidents for {args.serve} minutes")
    last = 0
    while time.time() < end:
        try:
            validator.reply()
            if time.time() - last > 10:
                last = time.time()
                miners.incidents()
        except Exception as e:  # noqa: BLE001 - keep serving
            say(f"will try again: {type(e).__name__}: {e}")
        time.sleep(3)
    return code


if __name__ == "__main__":
    sys.exit(main())
