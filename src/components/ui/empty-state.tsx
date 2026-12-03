import { cn } from '@/lib/utils';
/** What to show instead of an empty table: say what this page is for and give the one next step. */
export function EmptyState({ icon, title, children, action, className }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-12 text-center', className)}>
      {icon && <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-champagne/50 text-brown">{icon}</div>}
      <h2 className="font-serif text-xl text-brown">{title}</h2>
      {children && <p className="mt-1 max-w-md text-sm text-charcoal/70">{children}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
