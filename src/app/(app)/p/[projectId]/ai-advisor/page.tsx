import { loadProject } from '@/lib/load';
import { aiEnv } from '@/lib/server/env';
import { AdvisorClient } from './client';
export default async function AiAdvisor({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  return <AdvisorClient configured={!!aiEnv()} />;
}
