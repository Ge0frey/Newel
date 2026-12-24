import { useEffect } from 'react';
import { DISTANCES, type Km } from '../shared/types';
import { useAddress } from './lib/router';
import { Deadline } from './screens/Deadline';
import { Home } from './screens/Home';
import { Lost } from './screens/Lost';
import { Mark } from './screens/Mark';
import { Miners } from './screens/Miners';
import { PlanPage } from './screens/Plan';
import { Record } from './screens/Record';
import { Replay } from './screens/Replay';

function screen(address: string): { title: string; page: React.ReactNode } {
  const [path, query] = address.split('?');
  const [, area, a, b, c, more] = path!.replace(/\/$/, '').split('/');
  if (!area) return { title: 'Newel: how long until it arrives', page: <Home /> };
  if (area === 'adrift' && !a) return { title: 'Mark incident', page: <Mark /> };
  if (area === 'i' && a && !b) return { title: 'Deadline and boats', page: <Deadline key={a} id={a} /> };
  if (area === 'i' && a && b === 'plan' && !c) return { title: 'Plan', page: <PlanPage key={a} id={a} /> };
  if (area === 'record' && !a) return { title: 'Every promise', page: <Record /> };
  if (area === 'record' && a && b && DISTANCES.includes(Number(c) as Km) && !more)
    return {
      title: 'Buoy replay',
      page: <Replay key={address} round={a} buoy={b} km={Number(c) as Km} by={new URLSearchParams(query).get('by') ?? ''} />,
    };
  if (area === 'miners' && !a) return { title: 'Miners', page: <Miners /> };
  return { title: 'Page not found', page: <Lost what="There is nothing here" /> };
}

export function App() {
  const { title, page } = screen(useAddress());
  useEffect(() => {
    document.title = title.startsWith('Newel') ? title : `${title} · Newel`;
  }, [title]);
  return page;
}
