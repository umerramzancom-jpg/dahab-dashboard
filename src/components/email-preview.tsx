'use client';
import { useMemo } from 'react';
import { PREVIEW_VARS, renderEmail, unknownVariables, VARIABLES } from '@/lib/email/render';

/** Shows an email as the customer will see it, using sample data. The frame is sandboxed: nothing in the preview can run code. */
export function EmailPreview({ subject, body, buttonText, buttonUrl, storeName, promotional, postalAddress, product }: { subject: string; body: string; buttonText?: string | null; buttonUrl?: string | null; storeName: string; promotional: boolean; postalAddress?: string | null; product?: string | null }) {
  const r = useMemo(() => renderEmail({ subject, body, buttonText, buttonUrl }, { ...PREVIEW_VARS, ...(product ? { product_name: product } : {}), store_name: storeName }, { storeName, promotional, unsubscribeUrl: promotional ? '#' : undefined, postalAddress }), [subject, body, buttonText, buttonUrl, storeName, promotional, postalAddress, product]);
  const unknown = unknownVariables(subject, body, buttonText, buttonUrl);
  return (
    <div className="space-y-2">
      <p className="text-xs text-charcoal/60">Subject</p><p className="rounded-md border border-champagne bg-cream p-2 text-sm">{r.subject || <span className="text-charcoal/40">(empty)</span>}</p>
      {unknown.length > 0 && <p role="alert" className="text-xs text-red-800">Not recognised: {unknown.map((u) => `{{${u}}}`).join(', ')}. Check the spelling.</p>}
      <iframe title="Email preview" sandbox="" srcDoc={r.html} className="h-[420px] w-full rounded-md border border-champagne bg-white" />
    </div>
  );
}
export function VariableChips({ onPick }: { onPick: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Insert a variable">
      {VARIABLES.filter((v) => v.name !== 'unsubscribe_url').map((v) => <button key={v.name} type="button" title={v.label} onClick={() => onPick(`{{${v.name}}}`)} className="rounded-full border border-champagne bg-cream px-2 py-0.5 text-xs hover:bg-champagne/50">{`{{${v.name}}}`}</button>)}
    </div>
  );
}
