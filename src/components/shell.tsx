'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { FolderKanban, LogOut, Menu, Moon, Sun, UserRound, X } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { PROJECT_NAV, initials } from '@/lib/project';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';

export interface ShellProject { id: string; name: string; logoUrl: string | null; siteHost: string | null }
interface Props { userName: string; project?: ShellProject; projects?: { id: string; name: string }[]; children: React.ReactNode }

export function Shell({ userName, project, projects = [], children }: Props) {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const path = usePathname();
  const router = useRouter();
  useEffect(() => { setDark(document.documentElement.classList.contains('dark')); }, []);
  const toggleTheme = () => {
    const next = !dark; setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem('profitpilot-theme', next ? 'dark' : 'light'); } catch { /* storage unavailable: theme just won't persist */ }
  };
  const logout = async () => { await createClient().auth.signOut(); router.replace('/login'); router.refresh(); };
  const link = (href: string, label: string, icon?: React.ReactNode) => (
    <Link key={href} href={href} onClick={() => setOpen(false)}
      className={cn('flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-champagne/40', (path === href || path.startsWith(href + '/')) && 'bg-champagne/60 font-medium text-brown')}>{icon}{label}</Link>
  );
  return (
    <div className="min-h-screen md:flex">
      <aside className={cn('fixed inset-y-0 left-0 z-30 flex w-64 flex-col overflow-y-auto border-r border-champagne bg-cream p-4 transition-transform md:static md:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="mb-5 flex items-center justify-between">
          <Link href="/projects" className="font-serif text-xl tracking-wide text-brown">{BRAND.name}</Link>
          <button className="md:hidden" aria-label="Close menu" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        {project ? (
          <>
            <div className="mb-4 rounded-lg border border-champagne bg-ivory p-3">
              <div className="flex items-center gap-2">
                <Avatar name={project.name} url={project.logoUrl} />
                <div className="min-w-0"><p className="truncate text-sm font-medium" title={project.name}>{project.name}</p>{project.siteHost && <p className="truncate text-xs text-charcoal/60">{project.siteHost}</p>}</div>
              </div>
              {projects.length > 1 && (
                <select aria-label="Switch project" className="mt-2 h-9 w-full rounded-md border border-champagne bg-cream px-2 text-sm" value={project.id}
                  onChange={(e) => { setOpen(false); router.push(`/p/${e.target.value}/dashboard`); }}>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>)}
            </div>
            <nav className="space-y-1" aria-label="Project navigation">{PROJECT_NAV.map((n) => link(`/p/${project.id}/${n.slug}`, n.title))}</nav>
            <div className="mt-auto border-t border-champagne pt-3">{link('/projects', 'All projects', <FolderKanban size={15} />)}</div>
          </>
        ) : (
          <nav className="space-y-1" aria-label="Main navigation">{link('/projects', 'Projects', <FolderKanban size={15} />)}{link('/account', 'Account', <UserRound size={15} />)}</nav>
        )}
      </aside>
      {open && <div className="fixed inset-0 z-20 bg-charcoal/30 md:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-champagne bg-cream px-4">
          <button className="md:hidden" aria-label="Open menu" onClick={() => setOpen(true)}><Menu size={20} /></button>
          <span className="hidden text-sm text-brown md:block">{project ? <><Link href="/projects" className="hover:underline">Projects</Link> / {project.name}</> : 'Workspace'}</span>
          <div className="flex items-center gap-2 text-sm">
            <Button variant="ghost" onClick={toggleTheme} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>{dark ? <Sun size={16} /> : <Moon size={16} />}</Button>
            <Link href="/account" className="hidden hover:underline sm:inline">{userName}</Link>
            <Button variant="outline" onClick={logout} aria-label="Log out"><LogOut size={16} />Log out</Button>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}

export function Avatar({ name, url, size = 36 }: { name: string; url: string | null; size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  if (url) return <img src={url} alt="" width={size} height={size} className="shrink-0 rounded-md border border-champagne bg-cream object-cover" style={{ width: size, height: size }} />;
  return <span aria-hidden className="flex shrink-0 items-center justify-center rounded-md bg-brown text-xs font-semibold text-cream" style={{ width: size, height: size }}>{initials(name)}</span>;
}
