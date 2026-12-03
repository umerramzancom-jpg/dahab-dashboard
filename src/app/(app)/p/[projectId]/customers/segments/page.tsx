import { loadProject } from '@/lib/load';
import { loadOrders } from '@/lib/load-orders';
import { loadCustomers } from '@/lib/crm/load';
import { loadCustomSegments, segmentMembership } from '@/lib/crm/segment-data';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import { localISO } from '@/lib/dates';
import { SegmentsClient } from './client';

export const metadata = { title: 'Segments' };
export default async function SegmentsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId, project } = await loadProject(projectId);
  const [{ customers, needsMigration: noCustomers, error }, { orders }, cs] = await Promise.all([loadCustomers(projectId), loadOrders(projectId), loadCustomSegments(projectId)]);
  const { members } = segmentMembership(customers, orders, cs.segments, localISO(new Date(), project.timezone));
  const count = (k: string) => members.get(k)?.size ?? 0;
  return <SegmentsClient userId={userId} projectId={projectId} needsMigration={noCustomers || cs.needsMigration} error={error ?? cs.error} total={customers.filter((c) => !c.deleted_at).length}
    defaults={DEFAULT_SEGMENTS.map((d) => ({ ...d, count: d.available ? count(d.key) : 0 }))} custom={cs.segments.map((s) => ({ ...s, count: count(`custom:${s.id}`) }))} />;
}
