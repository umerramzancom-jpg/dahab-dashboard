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
