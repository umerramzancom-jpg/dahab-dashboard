import { notFound } from 'next/navigation';
import { loadProject } from '@/lib/load';
import { loadOrders } from '@/lib/load-orders';
import { loadCustomer } from '@/lib/crm/load';
import { customerMetrics } from '@/lib/crm/metrics';
import { localISO } from '@/lib/dates';
import { OPT } from '@/lib/ai/snapshot';
import { UUID_RE } from '@/lib/project';
import { loadJourney } from '@/lib/tracking/load';
import { loadWaConnection, loadWaMessages } from '@/lib/whatsapp/load';
import { loadCustomerSpin } from '@/lib/spin/load';
import { ProfileClient } from './client';

export const metadata = { title: 'Customer' };
export default async function CustomerPage({ params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const { project } = await loadProject(projectId);
  const { customer, consentLog } = await loadCustomer(projectId, id);
  if (!customer) notFound();
  const [{ orders }, journey, wa, waConn, spin] = await Promise.all([loadOrders(projectId), loadJourney(projectId, id), loadWaMessages(projectId, { customerId: id }), loadWaConnection(projectId), loadCustomerSpin(projectId, id)]);
  const mine = orders.filter((o) => o.customer_id === id).sort((a, b) => b.order_date.localeCompare(a.order_date));
  const metrics = customerMetrics(mine, OPT, localISO(new Date(), project.timezone));
  return <ProfileClient customer={customer} orders={mine} metrics={metrics} consentLog={consentLog} journey={journey} currency={project.currency} projectId={projectId} waHistory={wa} waConnected={waConn.conn?.status === 'connected'} spin={spin} />;
}
