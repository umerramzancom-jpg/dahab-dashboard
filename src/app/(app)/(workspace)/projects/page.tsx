import Link from 'next/link';
import { Globe, Plus } from 'lucide-react';
import { requireUser } from '@/lib/load';
import { signedLogoUrls } from '@/lib/logo';
import { PROJECT_COLS, siteName, type Project } from '@/lib/project';
import { Avatar } from '@/components/shell';
import { Card } from '@/components/ui/card';
import { Notice } from '@/components/ui/input';
import { friendlyDbError } from '@/lib/db-errors';

export default async function ProjectsPage() {
  const { supabase, user } = await requireUser();
  const [{ data, error }, { data: profile }] = await Promise.all([
    supabase.from('projects').select(PROJECT_COLS).order('created_at', { ascending: true }),
    supabase.from('profiles').select('plan,full_name').eq('id', user.id).maybeSingle(),
  ]);
  const { data: limit } = await supabase.from('plan_limits').select('max_projects').eq('plan', profile?.plan ?? 'free').maybeSingle();
  const projects = (data ?? []) as Project[];
  const logos = await signedLogoUrls(supabase, projects.map((p) => p.logo_path));
  const max = limit?.max_projects ?? null;
  const atLimit = max !== null && projects.length >= max;
  const first = (profile?.full_name ?? '').split(' ')[0];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl text-brown">{first ? `Welcome back, ${first}` : 'Your projects'}</h1>
          <p className="mt-1 text-sm text-charcoal/70">Each project is a separate business with its own data, settings and dashboard.{max !== null && <> You are using <strong>{projects.length} of {max}</strong> projects on the {profile?.plan ?? 'free'} plan.</>}</p>
        </div>
        {atLimit
          ? <span className="rounded-md border border-champagne px-4 py-2 text-sm text-charcoal/70" role="status">Project limit reached</span>
          : <Link href="/projects/new" className="inline-flex h-10 items-center gap-2 rounded-md bg-brown px-4 text-sm font-medium text-cream hover:bg-brown/90"><Plus size={16} />Add new project</Link>}
      </div>
      {error && <Notice kind="error">{friendlyDbError(error)}</Notice>}

      {projects.length === 0 && !error ? (
        <Card className="mx-auto max-w-xl space-y-3 p-8 text-center">
          <h2 className="font-serif text-xl text-brown">Create your first project</h2>
          <p className="text-sm text-charcoal/70">A project holds one business: its products, orders, ad campaigns and profit. You can add more projects any time.</p>
          <Link href="/projects/new" className="mx-auto inline-flex h-10 items-center gap-2 rounded-md bg-brown px-4 text-sm font-medium text-cream hover:bg-brown/90"><Plus size={16} />Add new project</Link>
        </Card>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <li key={p.id}>
              <Link href={`/p/${p.id}/dashboard`} className="block h-full rounded-lg border border-champagne bg-cream p-5 shadow-sm transition hover:border-brown/50 hover:shadow">
                <div className="flex items-start gap-3">
                  <Avatar name={p.name} url={p.logo_path ? logos[p.logo_path] ?? null : null} size={48} />
                  <div className="min-w-0">
                    <h2 className="truncate font-medium text-brown" title={p.name}>{p.name}</h2>
                    {p.business_name && p.business_name !== p.name && <p className="truncate text-xs text-charcoal/60">{p.business_name}</p>}
                    <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-charcoal/70"><Globe size={12} />{siteName(p.website_url) ?? 'No website added'}</p>
                  </div>
                </div>
                {p.description && <p className="mt-3 line-clamp-2 text-sm text-charcoal/70">{p.description}</p>}
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-champagne/50 px-2 py-1">{p.currency}</span>
                  <span className="rounded-full bg-champagne/50 px-2 py-1">{p.timezone}</span>
                  {p.industry && <span className="rounded-full bg-champagne/50 px-2 py-1">{p.industry}</span>}
                </div>
                <p className="mt-3 text-xs text-charcoal/60">Integrations: <span className="rounded bg-champagne/40 px-1.5 py-0.5">none connected</span></p>
              </Link>
            </li>))}
        </ul>
      )}
    </div>
  );
}
