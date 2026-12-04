import { loadProject } from '@/lib/load';
import { loadSpin } from '@/lib/spin/load';
import { SpinClient } from './client';

export const metadata = { title: 'Spin and win' };
export default async function SpinWheelPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  const r = await loadSpin(projectId);
  return <SpinClient projectId={projectId} {...r} />;
}
