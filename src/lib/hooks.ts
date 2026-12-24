import { type DependencyList, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

export type Loaded<T> = { state: 'loading'; value?: T } | { state: 'ready'; value: T } | { state: 'error'; error: unknown; value?: T };

/** Loads once per `deps`, and keeps the last value on the screen if a reload fails. */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList): [Loaded<T>, () => void] {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let current = true;
    load().then(
      (value) => current && setResult({ state: 'ready', value }),
      (error) => current && setResult((r) => ({ state: 'error', error, value: r.value })),
    );
    return () => {
      current = false;
    };
    // the caller lists what the loader depends on
  }, [...deps, turn]);
  return [result, useCallback(() => setTurn((n) => n + 1), [])];
}

/** Draws on a canvas when it comes near the screen, and again when its size or the fonts change. */
export function useDrawing(ref: RefObject<HTMLElement | null>, draw: () => void, deps: DependencyList) {
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let near = false;
    let frame = 0;
    const paint = () => {
      cancelAnimationFrame(frame);
      if (near) frame = requestAnimationFrame(() => latest.current());
    };
    const seen = new IntersectionObserver(
      ([e]) => {
        const was = near;
        near = e!.isIntersecting;
        if (near && !was) latest.current();
      },
      { rootMargin: '400px' },
    );
    const size = new ResizeObserver(paint);
    seen.observe(element);
    size.observe(element);
    document.fonts?.ready.then(paint);
    return () => {
      seen.disconnect();
      size.disconnect();
      cancelAnimationFrame(frame);
    };
  }, deps);
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const still = () => reduced.matches;

/** Runs the hours from one to another. A timer puts the end in place if the browser stops drawing frames. */
export function runHours(from: number, to: number, ms: number, show: (hour: number) => void, done?: () => void): () => void {
  let frame = 0;
  let over = false;
  const stop = () => {
    over = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const finish = () => {
    if (over) return;
    stop();
    show(to);
    done?.();
  };
  const timer = setTimeout(finish, still() ? 0 : ms + 900);
  if (!still()) {
    let start: number | null = null;
    const step = (now: number) => {
      if (over) return;
      start ??= now;
      const p = Math.min(1, (now - start) / ms);
      if (p >= 1) return finish();
      show(from + (to - from) * p);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  return stop;
}
