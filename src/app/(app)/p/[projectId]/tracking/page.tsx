import { loadProject } from '@/lib/load';
import { loadSite, loadStats } from '@/lib/tracking/load';
import { TrackingClient } from './client';

export const metadata = { title: 'Website tracking' };
export default async function TrackingPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  const { site, needsMigration, error } = await loadSite(projectId);
  const stats = site ? await loadStats(projectId) : null;
  return <TrackingClient projectId={projectId} site={site} stats={stats} needsMigration={needsMigration} error={error} />;
}
