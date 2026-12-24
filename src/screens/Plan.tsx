import { useRef, useState } from 'react';
import { basis } from '../../shared/incident';
import type { Answer } from '../../shared/types';
import { css, plume, type Series, tones } from '../dye/plume';
import { moment, position, zoneName } from '../lib/format';
import { useDrawing } from '../lib/hooks';
import { Link } from '../lib/router';
import { Bar } from '../parts/Bar';
import { clockOf, useIncident } from './Deadline';
import { Lost } from './Lost';

/** The answer's paths at the deadline, as a still picture. Turned the way the object drifts: west is left. */
function Still({ answer, seen, passed }: { answer: Answer; seen: number; passed: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useDrawing(
    ref,
    () => {
      const canvas = ref.current!;
      const [W, H] = [canvas.clientWidth, canvas.clientHeight];
      const west = Math.sin((answer.bearing * Math.PI) / 180) < 0 ? -1 : 1;
      const km = Math.min(answer.distance_km, 40);
      const scale = (W * 0.62) / Math.max(km, 10);
      const paths = answer.paths!.along.map((a, i): Series => [a.map((v) => v * west), answer.paths!.across[i]!.map((v) => v * west)]);
      plume(canvas, {
        paths,
        weights: answer.paths!.weights,
        step: answer.paths!.step,
        t: answer.kind === 'deadline' ? (Date.parse(answer.until!) - seen) / 3600_000 : 72,
        trail: 46,
        dt: 1.5,
        r0: 1,
        r1: 0.1,
        gain: 0.36,
        soft: 0.5,
        decay: 0.9,
        cell: 6,
        scale,
        x0: W * (west < 0 ? 0.84 : 0.16),
        y0: H * 0.46,
        line: km * west,
        ink: css(passed ? '--color-on-deep' : '--color-text'),
        tones: tones(passed ? 'deep' : ''),
      });
    },
    [answer, passed],
  );
  return <canvas ref={ref} aria-hidden="true" />;
}

function CopyLink() {
  const [said, setSaid] = useState('Copy link');
  const say = (text: string) => {
    setSaid(text);
    setTimeout(() => setSaid('Copy link'), 2_000);
  };
  // a browser can refuse the clipboard, or never answer: say so within half a second
  const copy = async () => {
    const never = new Promise((_, no) => setTimeout(no, 500));
    try {
      await Promise.race([navigator.clipboard.writeText(location.href), never]);
      say('Link copied');
    } catch {
      say('Copy it from the address bar');
    }
  };
  return (
    <button type="button" className="btn" onClick={copy}>
      {said}
    </button>
  );
}

export function PlanPage({ id }: { id: string }) {
  const { incident, failed } = useIncident(id);
  if (failed === 'missing') return <Lost what="No such plan" />;
  const plan = incident?.plan;
  const answer = plan && incident.answers[plan.answer];
  const zone = incident?.zone ?? 'UTC';
  const back = `/i/${id}`;
  const until = answer?.until ? Date.parse(answer.until) : null;
  const passed = Boolean(plan && answer?.kind === 'deadline' && until! < clockOf(incident!));
  const local = until === null ? null : moment(until, zone);
  const same = until !== null && moment(until).hm === local!.hm && moment(until).long === local!.long;
  const clock = until === null ? '' : same ? 'UTC' : `Local time (${zoneName(until, zone)}), ${moment(until).hm} UTC`;
  const approved = plan && moment(Date.parse(plan.approved), zone);
  const place = incident?.place.label ?? 'this incident';
  const known = incident?.sightings.slice(0, plan?.sightings ?? answer?.sightings) ?? []; // what the plan rests on, no later ones
  const { newest, earlier } = known.length ? basis(known) : { newest: null, earlier: null };
  const outdated = Boolean(plan && incident.sightings.length > known.length);
  const seen = newest && moment(Date.parse(newest.at), zone);

  return (
    <div className={`app on-plan${passed ? ' passed' : ''}`}>
      <Bar />
      <main className="scr plan-page">
        <div className={`title ${passed ? 'deep' : 'water'}`}>
          {answer?.paths && <Still answer={answer} seen={Date.parse(newest!.at)} passed={passed} />}
          <div role="status">
            <h2 className="vh">Plan</h2>
            {!incident ? (
              <>
                <p className="disp say">{failed === 'offline' ? 'The plan didn’t load' : 'Plan'}</p>
                <p className="when">{failed === 'offline' ? 'Trying again every few seconds.' : 'Its details are loading.'}</p>
              </>
            ) : !plan ? (
              <>
                <p className="disp say">Nothing approved yet</p>
                <p className="when">
                  <Link to={back}>Go back and pick a boat</Link>
                </p>
              </>
            ) : passed ? (
              <>
                <p className="disp say">This deadline has passed</p>
                <p className="when">
                  It was {local!.long} {local!.hm}. The plan is kept as it was approved.
                </p>
              </>
            ) : (
              <>
                <p className="disp say">Plan approved at {approved!.hm}</p>
                <p className="when">
                  by the <b>{plan.role}</b>, {approved!.long} {approved!.date} {approved!.month} {approved!.year}
                </p>
              </>
            )}
          </div>
        </div>
        <div className="plan paper">
          {incident && plan && (
            <>
              {outdated && (
                <p className="outdated deep" role="alert">
                  <b>It has been seen again since this was approved.</b> <Link to={back}>Check the new deadline</Link>
                </p>
              )}
              <div className="until">
                {answer?.kind === 'deadline' ? (
                  <>
                    <p>
                      Keep it from {place} until{answer.at_least && ' at least'}
                    </p>
                    <p className="disp big">
                      {local!.long} {local!.hm}
                    </p>
                    <p>
                      9 in 10. {clock}
                    </p>
                  </>
                ) : answer?.kind === 'not_before' ? (
                  <>
                    <p>Not expected at {place} before</p>
                    <p className="disp big">
                      {local!.long} {local!.hm}
                    </p>
                    <p>
                      {clock}
                    </p>
                  </>
                ) : (
                  <>
                    <p>Keep it from {place}</p>
                    <p className="disp big">Act now</p>
                    <p>Newel couldn’t promise a time.</p>
                  </>
                )}
              </div>
              <div className="orders">
                <p className="lbl">Orders</p>
                <ol>
                  {plan.boats.map((b) => {
                    const by = b.order_by && moment(Date.parse(b.order_by), zone);
                    return (
                      <li key={b.id}>
                        {by ? 'Order' : 'Send'} <b>{b.name}</b> {by ? 'by' : ''} <b>{by ? `${by.day} ${by.hm}` : 'now'}</b>
                        <small>
                          {b.base}, {b.knots} kn, ready in {b.ready} h{b.crosses_land ? '. Straight route crosses land' : ''}
                        </small>
                      </li>
                    );
                  })}
                </ol>
              </div>
              <div className="facts">
                <p>
                  <b>{earlier ? 'Seen twice,' : 'Seen once,'}</b> last at {position(newest!.lat, newest!.lon, 2)}, {seen!.long} {seen!.hm}.
                </p>
                {(incident.example || plan.boats.some((b) => b.sample)) && (
                  <p>
                    {incident.example && 'Example incident. '}
                    {plan.boats.some((b) => b.sample) && 'Sample boats, invented. '}
                    {incident.clock && 'A replay: its clock stands still.'}
                  </p>
                )}
                {passed && (
                  <p>
                    Approved by the {plan.role} at {approved!.hm}, {approved!.long} {approved!.date} {approved!.month}.
                  </p>
                )}
                <p>Prototype, not for real emergencies. Tested on buoys, not containers.</p>
              </div>
              <div className="acts">
                <CopyLink />
                <button type="button" className="btn quiet" onClick={() => window.print()}>
                  Print
                </button>
                <Link className="btn quiet" to={back}>
                  Back to the deadline
                </Link>
                <Link to="/record">How often do these hold?</Link>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
