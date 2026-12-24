import type { ReactNode } from 'react';
import { Link, useAddress } from '../lib/router';

const LINKS = [
  { to: '/adrift', label: 'Something is adrift', at: /^\/(adrift|i\/)/ },
  { to: '/record', label: 'Every promise', at: /^\/record/ },
  { to: '/miners', label: 'Miners', at: /^\/miners/ },
];

export function Bar({ home = false, children }: { home?: boolean; children?: ReactNode }) {
  const path = useAddress();
  const Name = home ? 'p' : 'h1';
  return (
    <header className="bar" data-clear="">
      <Name className="wordmark">
        <Link to="/">Newel</Link>
      </Name>
      <nav aria-label="Main">
        {LINKS.map((l) => (
          <Link key={l.to} to={l.to} aria-current={path === l.to ? 'page' : l.at.test(path) ? 'true' : undefined}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="status" role="status">
        {children ?? <p>Prototype, not for real emergencies</p>}
      </div>
    </header>
  );
}
