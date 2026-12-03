import { useCallback, useRef, useState } from 'react';
/** Wraps an async action so a button can show a spinner while it runs, and a double click cannot run it twice. */
export function usePending<A extends unknown[]>(fn: (...a: A) => Promise<unknown>): [(...a: A) => Promise<void>, boolean] {
  const [pending, setPending] = useState(false);
  const running = useRef(false), latest = useRef(fn); latest.current = fn;
  const run = useCallback(async (...a: A) => {
    if (running.current) return;
    running.current = true; setPending(true);
    try { await latest.current(...a); } finally { running.current = false; setPending(false); }
  }, []);
  return [run, pending];
}
