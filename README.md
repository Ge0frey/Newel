# Newel

When something is adrift at sea, Newel tells the duty officer how long they have before it arrives, and real ocean buoys check every promise in public.

In 2025, 1,478 containers were lost at sea. A drift map shows where one is going, but the officer has to know how long there is to act. Newel answers with a deadline and its odds, such as "You have until Friday 13:07. 9 in 10", or says that it can't promise and to act now. The answers come from miners on a Bittensor subnet, who are paid only when their forecasts beat a free ocean model on 50 real drifting buoys a day.

**Built for** the 2026 Bittensor Global Hackathon, Track 1 · **NetUID** 773 on testnet · **Try it:** https://newel.historiah.workers.dev · **Run it:** see [Setup](#setup)

Newel is a prototype and not for real emergencies. It is tested on buoys, not containers, and no duty officer has been consulted yet.

## What works
| Part | Status | Proof |
|---|---|---|
| Deadline or "act now" for one object and one place | Live. Ten questions on the public site took 5 to 9 seconds. As long as no miner has earned a share of the weights, the free ocean model answers alone, and the page says so. A new sighting gives a new answer, and earlier answers stay listed | [Mark an incident](https://newel.historiah.workers.dev/adrift), `newel/answer.py`, `tests/test_answer.py` |
| Boats that can still make it, and a plan to share | Works. The sample boats are invented and labelled; you can add your own | `shared/boats.ts`, `tests/boats.test.ts` |
| Daily sealed round on testnet | Live since 24 December 2026. The first round was graded on 27 December | [The round](https://newel.historiah.workers.dev/api/rounds/2026-12-24), `btcli query weights --netuid 773 --network test`, `newel/validator.py`, `tests/test_rounds.py` |
| Scores and weights | Work on testnet. In the first graded round the honest miner beat the free model by 6.1%, its copy gained 0% and the gambler lost 26.1%. Pay starts at 2% on average over seven rounds, and rounds still to come count as zero, so one good round isn't enough and all weight went to the subnet's owner. Plain copies of one model share one payment | `newel/score.py`, `tests/test_scoring.py`, `tests/test_chain.py` |
| Recomputing a round from public data | Works for every graded round and for archived days, on any computer. The first testnet round ends with "matches the chain" | `newel rescore`, `newel/rescore.py` |
| Every promise, broken ones first, with a replay of the real buoy | Works, with live rounds since 27 December. Eight archived days stay available, labelled as such | `src/screens/Record.tsx`, `src/screens/Replay.tsx` |

## Judging criteria
| Criterion | What we built | Where to look |
|---|---|---|
| Incentive mechanism design | One forecast earns two scores, both counted as the gain over a free ocean model. Files are time-locked, so nobody can copy. Seven cheats are tested, from always answering zero to a hundred lucky copies, and none earns as much as honest work. Ten plain copies of one model together earn what one would | `newel/score.py`, `newel/sealed.py`, `tests/test_scoring.py`, `tests/test_rounds.py` |
| Technical execution | A validator and four miners run on testnet with nobody watching: one failure never holds up the rest, and a program that hangs is started again. Anyone can redo their work with one command | `newel/rounds.py`, `newel/rescore.py`, `newel/service.py`, `tests/test_service.py`, `worker/index.ts` |
| Market relevance and commercial potential | A deadline with a public hit rate, not one more map | [The record](https://newel.historiah.workers.dev/record), [Market](#market-and-costs) |
| Suitability for Bittensor | Better forecasts make the promised time longer, and the ocean is the referee, so outside miners can compete without trusting us | `newel/promise.py`, [Miners](https://newel.historiah.workers.dev/miners) |
| Scalability and economic sustainability | The ground truth is free and worldwide, and running costs are close to zero | [Market and costs](#market-and-costs) |
| Go-to-market strategy | Spill responders and harbors first. No buyer has been contacted yet | [Market and costs](#market-and-costs) |

## How it works
1. **Draw.** Once a day a public random number from [drand](https://drand.love) picks 50 buoys out of about 1,000 that are reporting to NOAA.
2. **Lock.** Each miner hands in 20 possible paths per buoy for the next 72 hours. The file is encrypted until the round closes, and its SHA-256 goes on the chain.
3. **Grade.** Three days later each path is compared with where the buoy really went. 80% of the score is for the paths. 20% is for the deadline that they imply, where an hour promised too many costs nine times as much as an hour left unused.
4. **Pay.** Weights follow the average gain over the last seven rounds. An average under 2% earns nothing, so that a copy of the free model can't be paid by luck. Miners whose paths lie less than 4 km apart on average split one payment. If nobody beats it, all weight goes to the subnet's owner.
5. **Answer.** For an officer's question, the paid miners' paths are mixed by weight and widened by a margin fixed in advance. The deadline is the hour by which one path in ten has crossed the line. Our miners draw nothing at random for it, so asking again gives the same answer until the ocean data or the weights change. Under 15 km, in fast water, or when the forecasts disagree, there is no deadline: the answer is "act now".

**Start here:** `newel/score.py` (what earns), `newel/promise.py` (what is promised), `newel/rounds.py` (one round as plain arithmetic), `newel/validator.py` (the day), `newel/rescore.py` (the check).

**On past data:** over 400 buoys on eight dates, the honest forecast beats the free model by 17.4%, an exact copy gains 0%, and a single confident path loses 13.8%. With two sightings, 187 of 196 real arrivals at 25 km came after the promised time. These are archived currents, not live forecasts. Repeat it with `uv run python -m newel.backtest`.

## Code layout
| Folder | What's in it |
|---|---|
| `newel/` | The subnet in Python: forecasts, scoring, sealing, validator, miners, `newel rescore` |
| `worker/` | The website's API on Cloudflare: takes signed files, serves the record, passes on questions |
| `src/` | The web app. `dye/` draws the paths, `screens/` holds one file per page |
| `shared/` | Rules and types that the app and the API both use |
| `data/` | The archived buoys, and the sealed days of the seven-day trial |
| `scripts/` | A whole round on a local chain, the container's start script, the coastline cutter |
| `tests/` | Tests for all of it |

Tags in the tests: F1 daily round, F2 scores, F3 weights, F4 the team's miners, F5 record and replay, F6 deadline, F7 boats and plan, F8 rescore, F9 ranking, F10 shared payment, F11 new sightings.

## Tech stack
| Part | Technology | Why |
|---|---|---|
| Subnet | Python 3.12, `bittensor` 11.3, NumPy | `newel/chain.py` puts the fingerprints and weights on the chain |
| Time lock | `bittensor`'s drand time lock | Nobody can open a file early, the validator included |
| Ocean data | NOAA buoys, Open-Meteo currents | Public, worldwide, no key |
| Website | React 19, MapLibre, Vite, Cloudflare Workers and D1 | One free deployment for the app, the API and the public files |

## Setup
**Prerequisites:** Node 24 and [uv](https://docs.astral.sh/uv/), which brings Python 3.12. Tested on Linux.

```bash
git clone https://github.com/Ge0frey/Newel.git && cd Newel
npm ci
uv sync
```

## Run
**Check a day yourself.** No wallet and no keys:
```bash
uv run newel rescore 2026-12-24      # the first live round; ends with "matches the chain"
uv run newel rescore 2026-10-07      # an archived day; ends with "matches the site"
```

**The website on your computer:** `npm start`, then open http://localhost:8787. Your copy has no validator, so a new question gets no live answer there. The page then offers a saved example.

**A whole round on a local chain,** in about six minutes and without a wallet: `scripts/localnet.py` says how.

### Environment variables
The website and `newel rescore` need none. For your own miner or validator, copy `.env.example` to `.env`. Both need registered hotkeys.

| Variable | For | Needed by |
|---|---|---|
| `NEWEL_NETWORK` | `test`, or `local` for a chain on your computer | validator, miners |
| `NEWEL_NETUID` | The subnet's number, 773 on testnet | validator, miners |
| `NEWEL_API_URL` | The website's address | validator, miners |
| `NEWEL_WALLET` | The wallet's name | validator, miners |
| `NEWEL_VALIDATOR_HOTKEY` | The validator's public address | validator, miners |
| `NEWEL_STATE` | Where they keep their files; `var` if not set | optional |
| `NEWEL_TRIAL` | Where the seven-day trial's files are | optional |
| `NEWEL_KEYS` | The packed hotkeys, for the `Dockerfile` only | hosting |

## Tests
```bash
npm test                  # the API with its real SQL, the boat times, the rules for sightings
uv run pytest             # sealing, scoring, whole rounds, answers
```
The weights test needs a local chain and is skipped without one.

## Demo
1. Open the [home page](https://newel.historiah.workers.dev): a real buoy drifts toward a line, and the promise is kept.
2. Choose **Something is adrift**, then **Use the example**, then **Get the deadline**.
3. Pick a boat that can make it and approve the plan. The link shows the same plan to anyone.
4. Open **Every promise**, where broken ones come first, and replay one.
5. Run `uv run newel rescore 2026-12-24`.

## Market and costs
- **Who pays:** spill responders and harbors first, then marine insurers. This is a plan, not a result.
- **What exists,** as read in December 2026: AldaDrift sells drift forecasts from $299 a month. Castus gives a time window from a single engine; we found no public record of how often it held.
- **What it costs to run:** the website, the public files and the server run on free plans. A paid service would need commercial ocean data, because Open-Meteo's free data is for non-commercial use.

## Credits and licenses
Code: [MIT](LICENSE). Buoys: [NOAA OSMC](https://osmc.noaa.gov/). Currents: [Open-Meteo](https://open-meteo.com/), CC BY 4.0. Coast: [Natural Earth](https://www.naturalearthdata.com), public domain. Fonts: Besley, Commissioner and Sometype Mono, SIL Open Font License, in `public/fonts`. Containers lost in 2025: [World Shipping Council](https://www.worldshipping.org/news/world-shipping-council-releases-containers-lost-at-sea-report-2026-update).
