'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, X, XCircle } from 'lucide-react';
import { Notice } from '@/components/ui/input';

interface T { id: number; kind: 'ok' | 'error'; text: string }
interface Api { success: (text: string) => void; error: (text: string) => void }
const Ctx = createContext<Api | null>(null);
const NOOP: Api = { success: () => {}, error: () => {} };
export const useToast = (): Api => useContext(Ctx) ?? NOOP;

/** Small confirmation messages that appear for a few seconds and then leave, so a save never looks like nothing happened. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [list, setList] = useState<T[]>([]);
  const next = useRef(1);
  const drop = useCallback((id: number) => setList((l) => l.filter((t) => t.id !== id)), []);
  const push = useCallback((kind: T['kind'], text: string) => {
    const id = next.current++;
    setList((l) => [...l.slice(-3), { id, kind, text }]);
    setTimeout(() => drop(id), kind === 'ok' ? (text.length > 80 ? 7000 : 4000) : 8000);
  }, [drop]);
  const api = useMemo<Api>(() => ({ success: (t) => push('ok', t), error: (t) => push('error', t) }), [push]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[70] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-4 sm:items-end" aria-live="polite" aria-atomic="false">
        {list.map((t) => (
          <div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} className="toast pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-lg border border-champagne bg-cream p-3 text-sm text-charcoal shadow-lg">
            {t.kind === 'ok' ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-green-700" /> : <XCircle size={18} className="mt-0.5 shrink-0 text-red-700" />}
            <p className="min-w-0 flex-1">{t.text}</p>
            <button type="button" aria-label="Dismiss" onClick={() => drop(t.id)} className="shrink-0 rounded p-0.5 text-charcoal/50 hover:bg-champagne/40 hover:text-charcoal"><X size={14} /></button>
          </div>))}
      </div>
    </Ctx.Provider>
  );
}

/** Drop-in for the old `{msg && <Notice …>}`: a success becomes a toast, an error stays on the page next to the form where the person can fix it. */
export function Result({ msg }: { msg: { kind: 'ok' | 'error'; text: string } | null }) {
  const toast = useToast();
  useEffect(() => { if (msg?.kind === 'ok') toast.success(msg.text); }, [msg, toast]);
  if (!msg || msg.kind === 'ok') return null;
  return <Notice kind="error">{msg.text}</Notice>;
}
