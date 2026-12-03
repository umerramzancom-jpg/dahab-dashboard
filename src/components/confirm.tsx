'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

type Ask = (message: string) => Promise<boolean>;
const Ctx = createContext<Ask | null>(null);
/** `if (!(await ask('Delete this order?'))) return;` Falls back to the browser's own box when no provider is mounted. */
export const useConfirm = (): Ask => useContext(Ctx) ?? ((m) => Promise.resolve(typeof window !== 'undefined' && window.confirm(m)));

/** The button says what will happen ("Delete", "Disconnect", "Send"), taken from the first word of the question. */
export function labelFor(message: string): { label: string; danger: boolean } {
  const w = message.trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, '').toLowerCase() ?? '';
  const map: Record<string, string> = { delete: 'Delete', disconnect: 'Disconnect', send: 'Send now', cancel: 'Cancel it', run: 'Run it', add: 'Add them' };
  return { label: map[w] ?? 'Yes, continue', danger: ['delete', 'disconnect', 'cancel', 'send'].includes(w) };
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [q, setQ] = useState<{ message: string; done: (ok: boolean) => void } | null>(null);
  const ask = useCallback<Ask>((message) => new Promise((done) => setQ({ message, done })), []);
  const close = useCallback((ok: boolean) => { setQ((c) => { c?.done(ok); return null; }); }, []);
  const back = useRef<HTMLButtonElement>(null), opener = useRef<Element | null>(null);
  useEffect(() => {
    if (!q) return;
    opener.current = document.activeElement; back.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(false); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); (opener.current as HTMLElement | null)?.focus?.(); };
  }, [q, close]);
  const v = useMemo(() => (q ? labelFor(q.message) : null), [q]);
  return (
    <Ctx.Provider value={ask}>
      {children}
      {q && v && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-charcoal/40 p-3 backdrop-blur-[1px] sm:items-center" onClick={() => close(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-msg" className="w-full max-w-md rounded-lg border border-champagne bg-cream p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <p id="confirm-msg" className="text-sm leading-relaxed">{q.message}</p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button ref={back} variant="outline" onClick={() => close(false)}>Go back</Button>
              <Button className={v.danger ? 'bg-red-700 text-white hover:bg-red-700/90' : undefined} onClick={() => close(true)}>{v.label}</Button>
            </div>
          </div>
        </div>)}
    </Ctx.Provider>);
}
