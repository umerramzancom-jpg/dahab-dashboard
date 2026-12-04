'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Disc3, ChevronDown, ShieldCheck, BarChart3, Workflow, Calculator, FileBarChart, FileText, Mail, MessageCircle, MessagesSquare, Send, FlaskConical, FolderKanban, Gauge, Layers, LayoutDashboard, LogOut, Megaphone, Menu, Moon, Package, Plug, Radar, Receipt, Scale, Settings, Sparkles, Sun, Target, UserRound, Users, X } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { initials } from '@/lib/project';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';

type Icon = React.ComponentType<{ size?: number; className?: string }>;
/** Menu groups: what the owner does, in the order they do it. Titles match PROJECT_NAV. */
const GROUPS: { label: string; items: { slug: string; title: string; icon: Icon }[] }[] = [
  { label: 'Overview', items: [{ slug: 'dashboard', title: 'Dashboard', icon: LayoutDashboard }, { slug: 'ai-advisor', title: 'AI Advisor', icon: Sparkles }] },
  { label: 'Plan', items: [{ slug: 'products', title: 'Products', icon: Package }, { slug: 'unit-economics', title: 'Unit Economics', icon: Calculator }, { slug: 'breakeven-roas', title: 'Breakeven ROAS', icon: Scale }, { slug: 'budget-calculator', title: 'Budget Calculator', icon: Gauge }, { slug: 'ab-testing-planner', title: 'AB Testing Planner', icon: FlaskConical }] },
  { label: 'Customers', items: [{ slug: 'customers', title: 'Customers', icon: Users }, { slug: 'customers/segments', title: 'Segments', icon: Layers }, { slug: 'tracking', title: 'Website tracking', icon: Radar }] },
  { label: 'Email', items: [{ slug: 'email', title: 'Campaigns', icon: Mail }, { slug: 'email/templates', title: 'Templates', icon: FileText }, { slug: 'email/settings', title: 'Email settings', icon: Send }] },
  { label: 'WhatsApp', items: [{ slug: 'whatsapp', title: 'Campaigns', icon: MessageCircle }, { slug: 'whatsapp/inbox', title: 'Conversations', icon: MessagesSquare }, { slug: 'whatsapp/templates', title: 'WA templates', icon: FileText }, { slug: 'whatsapp/settings', title: 'WhatsApp settings', icon: Settings }] },
  { label: 'Automation', items: [{ slug: 'automations', title: 'Automations', icon: Workflow }, { slug: 'order-confirmation', title: 'Order confirmation', icon: ShieldCheck }, { slug: 'spin-wheel', title: 'Spin and win', icon: Disc3 }, { slug: 'campaign-analytics', title: 'Campaign analytics', icon: BarChart3 }] },
  { label: 'Advertising', items: [{ slug: 'campaigns', title: 'Campaigns', icon: Megaphone }, { slug: 'ad-performance', title: 'Ad Performance', icon: Target }] },
  { label: 'Sales & reports', items: [{ slug: 'orders-returns', title: 'Orders & Returns', icon: Receipt }, { slug: 'profitability-reports', title: 'Profitability Reports', icon: FileBarChart }] },
  { label: 'Setup', items: [{ slug: 'integrations', title: 'Integrations', icon: Plug }, { slug: 'settings', title: 'Project Settings', icon: Settings }] },
];
export interface ShellProject { id: string; name: string; logoUrl: string | null; siteHost: string | null }
interface Props { userName: string; project?: ShellProject; projects?: { id: string; name: string }[]; children: React.ReactNode }

export function Shell({ userName, project, projects = [], children }: Props) {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Overview: true });
  const path = usePathname();
  const router = useRouter();
  useEffect(() => { setPending(null); setOpen(false); }, [path]);   // the new page has arrived
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey); document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open]);
  useEffect(() => { setDark(document.documentElement.classList.contains('dark')); }, []);
  const toggleTheme = () => {
    const next = !dark; setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem('andaza-theme', next ? 'dark' : 'light'); } catch { /* storage unavailable: theme just won't persist */ }
  };
  const [leaving, setLeaving] = useState(false);
  const logout = async () => { setLeaving(true); await createClient().auth.signOut(); router.replace('/login'); router.refresh(); };
  const link = (href: string, label: string, icon?: React.ReactNode) => {
    const inside = (h: string) => path === h || path.startsWith(h + '/'), deeper = GROUPS.some((g) => g.items.some((n) => { const h = `/p/${project?.id}/${n.slug}`; return h !== href && h.startsWith(href + '/') && inside(h); }));
    const active = inside(href) && !deeper && !(href.endsWith('/customers') && path.startsWith(href + '/segments')), loading = pending === href && !active;
    return (
      <Link key={href} href={href} onClick={() => { if (!active) setPending(href); setOpen(false); }} aria-current={active ? 'page' : undefined}
        className={cn('group relative flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors hover:bg-champagne/40', active && 'bg-champagne/60 font-medium text-brown', loading && 'bg-champagne/30 text-brown')}>
        {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-brown" />}
        <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center', !active && !loading && 'text-charcoal/50 group-hover:text-brown')}>{loading ? <span className="spinner" /> : icon}</span>
        <span className="truncate">{label}</span>
      </Link>
    );
  };
  return (
    <div className="min-h-screen md:flex">
      <a href="#content" className="sr-only z-50 rounded-md bg-brown px-3 py-2 text-cream focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to content</a>
      <aside className={cn('fixed inset-y-0 left-0 z-30 flex w-64 flex-col overflow-y-auto border-r border-champagne bg-cream p-4 transition-transform duration-200 md:sticky md:top-0 md:h-screen md:shrink-0 md:translate-x-0', open ? 'translate-x-0 shadow-xl' : '-translate-x-full')}>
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
            <nav className="space-y-4" aria-label="Project navigation">
              {GROUPS.map((g) => {
                const here = g.items.some((n) => { const h = `/p/${project.id}/${n.slug}`; return path === h || path.startsWith(h + '/'); });
                const isOpen = here || openGroups[g.label] === true;
                return (
                  <div key={g.label}>
                    <button type="button" aria-expanded={isOpen} aria-controls={`nav-${g.label}`} disabled={here}
                      onClick={() => setOpenGroups((o) => ({ ...o, [g.label]: !isOpen }))}
                      className="mb-1 flex w-full items-center justify-between rounded-md px-3 py-1 text-xs font-medium text-charcoal/60 hover:bg-champagne/30 disabled:cursor-default disabled:hover:bg-transparent">
                      <span>{g.label}</span>{!here && <ChevronDown size={14} className={cn('transition-transform', isOpen && 'rotate-180')} />}
                    </button>
                    <div id={`nav-${g.label}`} className={cn('space-y-0.5', !isOpen && 'hidden')}>{g.items.map((n) => link(`/p/${project.id}/${n.slug}`, n.title, <n.icon size={16} />))}</div>
                  </div>);
              })}
            </nav>
            <div className="mt-auto border-t border-champagne pt-3">{link('/projects', 'All projects', <FolderKanban size={15} />)}</div>
          </>
        ) : (
          <nav className="space-y-1" aria-label="Main navigation">{link('/projects', 'Projects', <FolderKanban size={15} />)}{link('/account', 'Account', <UserRound size={15} />)}</nav>
        )}
      </aside>
      {open && <div aria-hidden className="fixed inset-0 z-20 bg-charcoal/40 backdrop-blur-[1px] md:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-3 border-b border-champagne bg-cream/90 px-4 backdrop-blur">
          <button className="-ml-1 flex h-10 w-10 items-center justify-center rounded-md hover:bg-champagne/40 md:hidden" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={20} /></button>
          {project && <span className="min-w-0 flex-1 truncate font-medium text-brown md:hidden">{project.name}</span>}
          <span className="hidden min-w-0 truncate text-sm text-brown md:block">{project ? <><Link href="/projects" className="hover:underline">Projects</Link> / {project.name}</> : 'Workspace'}</span>
          <div className="flex items-center gap-2 text-sm">
            <Button variant="ghost" onClick={toggleTheme} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>{dark ? <Sun size={16} /> : <Moon size={16} />}</Button>
            <Link href="/account" className="hidden hover:underline sm:inline">{userName}</Link>
            <Button variant="outline" onClick={logout} loading={leaving} aria-label="Log out">{!leaving && <LogOut size={16} />}<span className="hidden sm:inline">Log out</span></Button>
          </div>
        </header>
        <main id="content" className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}

export function Avatar({ name, url, size = 36 }: { name: string; url: string | null; size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  if (url) return <img src={url} alt="" width={size} height={size} className="shrink-0 rounded-md border border-champagne bg-cream object-cover" style={{ width: size, height: size }} />;
  return <span aria-hidden className="flex shrink-0 items-center justify-center rounded-md bg-brown text-xs font-semibold text-cream" style={{ width: size, height: size }}>{initials(name)}</span>;
}
