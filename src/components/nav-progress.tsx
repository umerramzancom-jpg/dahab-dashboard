'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

/** Thin progress bar at the top of the screen. Starts the moment an internal link is clicked and finishes when the new page has arrived,
 *  so every tab or menu click gives instant feedback even while the server is still preparing the page. */
export function NavProgress() {
  const path = usePathname();
  const [state, setState] = useState<'idle' | 'run' | 'done'>('idle');
  const [w, setW] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failsafe = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => { if (timer.current) clearInterval(timer.current); if (failsafe.current) clearTimeout(failsafe.current); timer.current = failsafe.current = null; };

  useEffect(() => {
    const start = () => {
      stop(); if (hide.current) clearTimeout(hide.current);
      setState('run'); setW(8);
      timer.current = setInterval(() => setW((x) => x + (90 - x) * 0.08), 200);   // creeps towards 90% and never reaches the end by itself
      failsafe.current = setTimeout(() => finish(), 20000);                          // never leave the bar stuck
    };
    const finish = () => { stop(); setW(100); setState('done'); hide.current = setTimeout(() => { setState('idle'); setW(0); }, 350); };
    (window as unknown as { __navFinish?: () => void }).__navFinish = finish;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      start();
    };
    document.addEventListener('click', onClick);
    return () => { document.removeEventListener('click', onClick); stop(); if (hide.current) clearTimeout(hide.current); };
  }, []);
  useEffect(() => { (window as unknown as { __navFinish?: () => void }).__navFinish?.(); }, [path]);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[3px]">
      <div className="h-full bg-brown shadow-[0_0_8px_rgb(var(--c-dusty))]" style={{ width: `${w}%`, opacity: state === 'idle' ? 0 : 1, transition: state === 'done' ? 'width 200ms ease-out, opacity 300ms ease 150ms' : 'width 200ms linear' }} />
    </div>
  );
}
