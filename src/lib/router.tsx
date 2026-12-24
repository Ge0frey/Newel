import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react';

/** Real addresses without a routing library: every screen can be opened, refreshed and shared. */
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());
addEventListener('popstate', changed);

export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  changed();
  if (!replace) scrollTo(0, 0);
}

export function useAddress(): string {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => location.pathname + location.search,
  );
}

export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={go} {...rest} />;
}
