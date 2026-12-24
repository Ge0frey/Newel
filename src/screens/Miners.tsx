import { blockUrl, fullDay, inWords, moment, plural } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { useShown } from '../lib/shown';
import { api } from '../lib/api';
import { Bar } from '../parts/Bar';
import { Samples } from '../parts/Samples';

const PICTURED = 12;

export function Miners() {
  const { shown, told, again } = useShown();
  const [status] = useLoad(api.status, []);
  const cards = shown?.cards ?? [];
  const team = cards.filter((c) => c.team || !shown?.live);
  const cheats = team.filter((c) => c.cheat).length;
  const live = shown?.live;
  const ranking = told.value;
  const rounds = ranking?.rounds.length ?? 0;
  const netuid = ranking?.netuid;
  const first = status.value?.first_results;
  const updated = ranking?.updated ? moment(Date.parse(ranking.updated)) : null;

  return (
    <div className="app on-miners">
      <Bar />
      <main className="scr miners water">
        <header>
          <h2 className="disp">
            {shown ? `${inWords(cards.length)} miners,` : 'Miners,'}
            <br />
            the same buoy
          </h2>
          <div className="about">
            {shown && (
              <p>
                Newel’s team runs {team.length === cards.length ? `all ${inWords(team.length).toLowerCase()}` : `${inWords(team.length).toLowerCase()} of them`},{' '}
                {inWords(cheats).toLowerCase()} of them as cheats, to show what each strategy earns. The pictures show what each one forecast for the
                buoy on the home page, turned so that the line stands upright.
              </p>
            )}
            {live ? (
              <p className="muted">
                Shares count the last seven rounds of 50 buoys each, not this one buoy.
                {rounds < 7 && ` There ${rounds === 1 ? 'is one round' : `are ${rounds} rounds`} so far, and the ones still to come count as zero.`}
                {updated && ` This is the ranking of ${updated.date} ${updated.mon}, ${updated.hm} UTC.`}{' '}
                {ranking?.block ? (
                  <>
                    These are the weights on testnet subnet {netuid} at <a href={blockUrl(ranking.block)}>block {ranking.block}</a>. Read them from the
                    chain with <code>btcli query weights --netuid {netuid} --network test</code>.
                  </>
                ) : (
                  'The newest weights are on their way to the chain.'
                )}
              </p>
            ) : (
              <p className="muted">
                {told.state === 'error' ? (
                  <>
                    The live ranking didn’t load, so these are archived rounds.{' '}
                    <button type="button" className="link" onClick={again}>
                      Try again
                    </button>
                  </>
                ) : (
                  shown && (
                    <>
                      <b>No scored rounds yet.</b>{' '}
                      {netuid ? `${plural(ranking!.miners.length, 'miner')} are registered on testnet subnet ${netuid}` : 'The subnet isn’t running yet'}
                      {first ? `, and the first results are due on ${fullDay(Date.parse(first))}` : ''}. Until then, this is what the same four
                      strategies earned in archived rounds.
                    </>
                  )
                )}
              </p>
            )}
          </div>
        </header>
        {shown && <Samples cards={cards.slice(0, PICTURED)} shown={shown.drift} full archived={!live} />}
        {cards.length > PICTURED && <p className="empty">{plural(cards.length - PICTURED, 'more miner')} with a smaller share or none.</p>}
      </main>
    </div>
  );
}
