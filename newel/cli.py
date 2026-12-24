"""newel: check a round, or run the subnet's validator and miners.

    newel rescore 2026-10-07              recompute a round from public data; 0 matches, 1 differs, 2 too early
    newel validator                       open, grade and answer (needs the validator's key)
    newel miners [good simple ...]        run the team's miners (needs their keys)

Settings come from the environment or from a .env file; .env.example lists them.
"""

import argparse
import os
import re
import sys
from pathlib import Path

SITE = "https://newel.historiah.workers.dev"


def settings():
    file = Path(".env")
    for line in file.read_text().splitlines() if file.exists() else ():
        name, _, value = line.partition("=")
        if value and not line.startswith("#"):
            os.environ.setdefault(name.strip(), value.strip())
    e = os.environ.get
    return {
        "network": e("NEWEL_NETWORK", "test"),
        "netuid": e("NEWEL_NETUID"),
        "url": e("NEWEL_API_URL", SITE).rstrip("/"),
        "wallet": e("NEWEL_WALLET", "newel"),
        "validator": e("NEWEL_VALIDATOR_HOTKEY"),
        "state": Path(e("NEWEL_STATE", "var")),
    }


def wallet(name, hotkey):
    from bittensor.wallet import Wallet

    return Wallet(name=name, hotkey=hotkey)


def date(text):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        raise argparse.ArgumentTypeError("a round is named by its day, such as 2026-10-07")
    return text


def miner(text):
    from .miners import MINERS

    if text not in MINERS:
        raise argparse.ArgumentTypeError(f"no miner is called {text!r}; there are {', '.join(MINERS)}")
    return text


def main(argv=None):
    from .miners import MINERS

    parser = argparse.ArgumentParser(prog="newel", description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("rescore", help="recompute a round from public data")
    one.add_argument("round", type=date)
    one.add_argument("--files", help="a folder with the miners' files, instead of downloading them")
    commands.add_parser("validator", help="run the validator")
    some = commands.add_parser("miners", help="run the team's miners")
    some.add_argument("who", nargs="*", type=miner, help=f"any of {', '.join(MINERS)}; all of them if none is named")
    args, s = parser.parse_args(argv), settings()

    if args.command == "rescore":
        from .net import Unavailable
        from .rescore import DIFFERS
        from .rescore import main as rescore

        try:
            return rescore(args.round, s["url"], s["network"], args.files)
        except Unavailable as e:
            print(f"Missing data, so nothing was checked: {e}")
            return DIFFERS

    if not s["netuid"]:
        parser.error("NEWEL_NETUID is missing: the number of the subnet")
    from .chain import Chain
    from .site import Site

    chain = Chain(s["network"], s["netuid"])
    if args.command == "validator":
        from .validator import Store, Validator

        mine = wallet(s["wallet"], "validator")
        team = {}
        for who in MINERS:
            try:
                team[wallet(s["wallet"], who).hotkey.ss58_address] = who
            except Exception:  # noqa: BLE001, S112 - this computer doesn't hold that miner's key
                continue
        site = Site(s["url"], mine.hotkey, mine.hotkey.ss58_address)
        Validator(chain, mine, site, Store(s["state"] / "validator.sqlite"), team).run()
    else:
        from .miner import Miners

        if not s["validator"]:
            parser.error("NEWEL_VALIDATOR_HOTKEY is missing: the validator's public address")
        wallets = {who: wallet(s["wallet"], who) for who in args.who or MINERS}
        sites = {who: Site(s["url"], w.hotkey, s["validator"]) for who, w in wallets.items()}
        Miners(chain, wallets, sites, s["state"] / "miners").run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
