import * as React from 'react';
import { cn } from '@/lib/utils';
type P = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'outline' | 'ghost'; loading?: boolean };
export const Button = React.forwardRef<HTMLButtonElement, P>(({ className, variant = 'primary', loading, children, disabled, ...p }, ref) => (
  <button ref={ref} className={cn(
    'inline-flex h-10 select-none items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition active:translate-y-px disabled:opacity-50 disabled:pointer-events-none',
    variant === 'primary' && 'bg-brown text-cream hover:bg-brown/90',
    variant === 'outline' && 'border border-champagne bg-cream hover:bg-champagne/40',
    variant === 'ghost' && 'hover:bg-champagne/40', className)} disabled={disabled || loading} aria-busy={loading || undefined} {...p}>{loading && <span className="spinner" aria-hidden />}{children}</button>
));
Button.displayName = 'Button';
