import { loadProject, loadStoreConfig, requireUser } from '@/lib/load';
import { StoreCosts } from '@/components/store-costs';
import { signedLogoUrls } from '@/lib/logo';
import { ProjectForm } from '@/components/project-form';
import { Card } from '@/components/ui/card';
import { SampleData } from '../sample-data';
import { DangerZone } from './danger-zone';

export default async function ProjectSettings({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project, userId } = await loadProject(projectId);
  const { supabase } = await requireUser();
  const cfg = await loadStoreConfig(projectId);
  const logos = await signedLogoUrls(supabase, [project.logo_path]);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="font-serif text-2xl text-brown">Project settings</h1>
      <Card><ProjectForm mode="edit" userId={userId} project={project} logoUrl={project.logo_path ? logos[project.logo_path] ?? null : null} /></Card>
      <StoreCosts userId={userId} projectId={projectId} currency={project.currency} globals={cfg.globals} targets={cfg.targets} needsMigration={cfg.needsMigration} detail={cfg.detail} />
      <SampleData />
      <DangerZone />
    </div>
  );
}
