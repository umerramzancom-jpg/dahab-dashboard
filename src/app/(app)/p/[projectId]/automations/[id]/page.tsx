import { notFound } from 'next/navigation';
import { loadProject } from '@/lib/load';
import { loadWorkflow } from '@/lib/automation/load';
import { EditorClient } from './client';

export const metadata = { title: 'Automation' };
export default async function AutomationPage({ params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  await loadProject(projectId);
  const r = await loadWorkflow(projectId, id);
  if (!r) notFound();
  return <EditorClient projectId={projectId} {...r} />;
}
