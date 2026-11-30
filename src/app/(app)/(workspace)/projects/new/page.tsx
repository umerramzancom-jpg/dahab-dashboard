import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/load';
import { ProjectForm } from '@/components/project-form';
import { Card } from '@/components/ui/card';

export default async function NewProjectPage() {
  const { supabase, user } = await requireUser();
  const [{ data: profile }, { count }] = await Promise.all([
    supabase.from('profiles').select('plan,preferred_currency').eq('id', user.id).maybeSingle(),
    supabase.from('projects').select('id', { count: 'exact', head: true }),
  ]);
  const { data: limit } = await supabase.from('plan_limits').select('max_projects').eq('plan', profile?.plan ?? 'free').maybeSingle();
  if (limit && (count ?? 0) >= limit.max_projects) redirect('/projects');
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div><Link href="/projects" className="text-sm underline">← All projects</Link><h1 className="mt-1 font-serif text-2xl text-brown">Add new project</h1>
        <p className="text-sm text-charcoal/70">You can connect WooCommerce and Meta Ads after the project is created, or later from Integrations.</p></div>
      <Card><ProjectForm mode="create" userId={user.id} defaultCurrency={profile?.preferred_currency ?? 'PKR'} /></Card>
    </div>
  );
}
