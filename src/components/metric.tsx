import { cn } from '@/lib/utils';
export function Metric({ label, value, help, tone }: { label: string; value: string; help?: React.ReactNode; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className="rounded-lg border border-champagne bg-cream p-4">
      <p className="text-xs uppercase tracking-wide text-brown">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold', tone === 'good' && 'text-green-800', tone === 'bad' && 'text-red-800', tone === 'warn' && 'text-amber-800')}>{value}</p>
      {help && <p className="mt-1 text-xs text-charcoal/60">{help}</p>}
    </div>
  );
}
