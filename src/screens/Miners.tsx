import type { MinerCard, Round } from '../../shared/types';
import saved from '../data/shown.json';
import { driftOf } from '../lib/drift';
import { Bar } from '../parts/Bar';
import { Samples } from '../parts/Samples';

const SAVED = saved as unknown as { round: Round; miners: MinerCard[] };
const SHOWN = driftOf(SAVED.round, SAVED.round.buoys[0]!, 25);

export function Miners() {
  return (
    <div className="app on-miners">
      <Bar />
      <main className="scr miners water">
        <header>
          <h2 className="disp">
            Four miners,
            <br />
            the same buoy
          </h2>
          <div className="about">
            <p>
              Newel’s team runs all four, two of them as cheats, to show what each strategy earns. The pictures show what each one forecast for
              the buoy on the home page, turned so that the line stands upright.
            </p>
            <p className="muted">
              Shares count the last seven rounds of 50 buoys each, not this one buoy. These rounds are archived. Once the subnet runs on testnet,
              each share links to its weight on the chain.
            </p>
          </div>
        </header>
        <Samples cards={SAVED.miners} shown={SHOWN} full archived />
      </main>
    </div>
  );
}
