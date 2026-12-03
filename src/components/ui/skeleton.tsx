import { cn } from '@/lib/utils';
/** Grey placeholder block with a gentle shimmer (stills automatically for people who prefer reduced motion). */
export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cn('skeleton rounded-md bg-champagne/50', className)} />;

/** Generic page placeholder: title, a row of figures, then content blocks. Used by every route's loading state. */
export function PageSkeleton({ rows = 4, cards = 2 }: { rows?: number; cards?: number }) {
  return (
    <div role="status" aria-live="polite" className="mx-auto max-w-6xl space-y-6">
      <span className="sr-only">Loading…</span>
      <div className="space-y-2"><Skeleton className="h-8 w-56" /><Skeleton className="h-4 w-80 max-w-full" /></div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: rows }, (_, i) => <div key={i} className="space-y-3 rounded-lg border border-champagne bg-cream p-4"><Skeleton className="h-3 w-20" /><Skeleton className="h-7 w-28" /></div>)}</div>
      {Array.from({ length: cards }, (_, i) => <div key={i} className="space-y-3 rounded-lg border border-champagne bg-cream p-5"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-11/12" /><Skeleton className="h-3 w-3/5" /></div>)}
    </div>
  );
}

const wrap = (children: React.ReactNode) => <div role="status" aria-live="polite" className="mx-auto max-w-6xl space-y-5"><span className="sr-only">Loading…</span>{children}</div>;
const Title = ({ button }: { button?: boolean }) => <div className="flex items-center justify-between gap-3"><div className="space-y-2"><Skeleton className="h-8 w-48" /><Skeleton className="h-3 w-72 max-w-full" /></div>{button && <Skeleton className="h-10 w-32" />}</div>;
const Figures = ({ n = 4 }: { n?: number }) => <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: n }, (_, i) => <div key={i} className="space-y-3 rounded-lg border border-champagne bg-cream p-4"><Skeleton className="h-3 w-20" /><Skeleton className="h-7 w-28" /></div>)}</div>;
const Toolbar = () => <div className="flex flex-wrap gap-2"><Skeleton className="h-10 w-64 max-w-full" /><Skeleton className="h-10 w-36" /></div>;
export function TableBlock({ cols = 6, rows = 6 }: { cols?: number; rows?: number }) {
  return (
    <div className="overflow-hidden rounded-lg border border-champagne bg-cream">
      <div className="flex gap-4 border-b border-champagne p-3">{Array.from({ length: cols }, (_, i) => <Skeleton key={i} className="h-3 flex-1" />)}</div>
      {Array.from({ length: rows }, (_, r) => <div key={r} className="flex gap-4 border-b border-champagne/60 p-3 last:border-0">{Array.from({ length: cols }, (_, i) => <Skeleton key={i} className={cn('h-4 flex-1', i === 0 && 'max-w-[28%]')} />)}</div>)}
    </div>
  );
}
const Chart = ({ h = 'h-64' }: { h?: string }) => <div className="rounded-lg border border-champagne bg-cream p-5"><Skeleton className="mb-4 h-4 w-40" /><Skeleton className={cn('w-full', h)} /></div>;
const Form = ({ fields = 6 }: { fields?: number }) => <div className="grid gap-4 rounded-lg border border-champagne bg-cream p-5 sm:grid-cols-2">{Array.from({ length: fields }, (_, i) => <div key={i} className="space-y-2"><Skeleton className="h-3 w-24" /><Skeleton className="h-10 w-full" /></div>)}</div>;

export const DashboardSkeleton = () => wrap(<><Title /><div className="flex flex-wrap gap-2"><Skeleton className="h-9 w-24" /><Skeleton className="h-9 w-24" /><Skeleton className="h-9 w-24" /></div><Figures n={4} /><Figures n={4} /><div className="grid gap-4 lg:grid-cols-2"><Chart /><Chart /></div><TableBlock cols={5} rows={4} /></>);
export const ListSkeleton = ({ cols = 6, button = true }: { cols?: number; button?: boolean }) => wrap(<><Title button={button} /><Toolbar /><TableBlock cols={cols} rows={7} /></>);
export const ToolSkeleton = () => wrap(<><Title /><div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]"><Form fields={6} /><div className="space-y-4"><Figures n={2} /><Chart h="h-40" /></div></div></>);
export const ReportSkeleton = () => wrap(<><Title /><Toolbar /><Figures n={4} /><Chart /><TableBlock cols={6} rows={5} /></>);
export const IntegrationsSkeleton = () => wrap(<><Title button /><div className="space-y-3">{[0, 1].map((i) => <div key={i} className="flex items-center gap-4 rounded-lg border border-champagne bg-cream p-5"><Skeleton className="h-10 w-10 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-48" /><Skeleton className="h-3 w-72 max-w-full" /></div><Skeleton className="h-9 w-24" /></div>)}</div></>);
export const AdvisorSkeleton = () => wrap(<><Title /><div className="rounded-lg border border-champagne bg-cream p-5"><Skeleton className="mb-3 h-4 w-28" /><div className="grid gap-2 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div></div><div className="rounded-lg border border-champagne bg-cream p-5"><Skeleton className="h-16 w-full" /></div></>);
export const SettingsSkeleton = () => wrap(<><Title /><Form fields={8} /></>);
