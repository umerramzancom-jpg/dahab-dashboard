import * as React from 'react';
import { cn } from '@/lib/utils';
type P = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'outline' | 'ghost' };
export const Button = React.forwardRef<HTMLButtonElement, P>(({ className, variant = 'primary', ...p }, ref) => (
  <button ref={ref} className={cn(
    'inline-flex h-10 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none',
    variant === 'primary' && 'bg-brown text-cream hover:bg-brown/90',
    variant === 'outline' && 'border border-champagne bg-cream hover:bg-champagne/40',
    variant === 'ghost' && 'hover:bg-champagne/40', className)} {...p} />
));
Button.displayName = 'Button';
