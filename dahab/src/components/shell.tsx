'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { LogOut, Menu, Moon, Sun, X } from 'lucide-react';
import { NAV } from '@/lib/nav';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';

export function Shell({ name, business, children }: { name: string; business: string | null; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const router = useRouter();
  const [dark, setDark] = useState(false);
  useEffect(() => { setDark(document.documentElement.classList.contains('dark')); }, []);
  const toggleTheme = () => {
    const next = !dark; setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem('dahab-theme', next ? 'dark' : 'light'); } catch { /* storage unavailable: theme just won't persist */ }
  };
  const logout = async () => { await createClient().auth.signOut(); router.replace('/login'); router.refresh(); };
  return (
    <div className="min-h-screen md:flex">
      <aside className={cn('fixed inset-y-0 left-0 z-30 w-64 border-r border-champagne bg-cream p-4 transition-transform md:static md:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="mb-6 flex items-center justify-between">
          <span className="font-serif text-xl tracking-[0.3em] text-brown">DAHAB</span>
          <button className="md:hidden" aria-label="Close menu" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        <nav className="space-y-1">
          {NAV.map((n) => (
            <Link key={n.slug} href={`/${n.slug}`} onClick={() => setOpen(false)}
              className={cn('block rounded-md px-3 py-2 text-sm hover:bg-champagne/40', path === `/${n.slug}` && 'bg-champagne/60 font-medium text-brown')}>
              {n.title}
            </Link>
          ))}
        </nav>
      </aside>
      {open && <div className="fixed inset-0 z-20 bg-charcoal/30 md:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-champagne bg-cream px-4">
          <button className="md:hidden" aria-label="Open menu" onClick={() => setOpen(true)}><Menu size={20} /></button>
          <span className="hidden text-sm text-brown md:block">{business ?? ''}</span>
          <div className="flex items-center gap-3 text-sm"><Button variant="ghost" onClick={toggleTheme} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>{dark ? <Sun size={16} /> : <Moon size={16} />}</Button><span>{name}</span>
            <Button variant="outline" onClick={logout} aria-label="Log out"><LogOut size={16} />Log out</Button></div>
        </header>
        <main className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}
