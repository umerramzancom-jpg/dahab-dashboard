import { cn } from '@/lib/utils';
export const Card = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) =>
  <div className={cn('rounded-lg border border-champagne bg-cream p-5 shadow-sm', className)} {...p} />;
