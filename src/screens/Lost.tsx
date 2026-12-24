import { Link } from '../lib/router';
import { Bar } from '../parts/Bar';

export function Lost({ what, children = 'Check the link, or' }: { what: string; children?: string }) {
  return (
    <div className="app on-lost">
      <Bar />
      <main className="scr lost">
        <h2 className="disp">{what}</h2>
        <p>
          {children} <Link to="/adrift">mark an incident</Link>.
        </p>
      </main>
    </div>
  );
}
