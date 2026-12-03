import { loadProject } from '@/lib/load';
import { loadOrders } from '@/lib/load-orders';
import { loadCustomers } from '@/lib/crm/load';
import { customerMetrics, groupByCustomer } from '@/lib/crm/metrics';
import { localISO } from '@/lib/dates';
import { OPT } from '@/lib/ai/snapshot';
import { loadCustomSegments, segmentMembership } from '@/lib/crm/segment-data';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import { abandonedIds } from '@/lib/crm/journey';
import { loadCheckoutEvents, loadSite } from '@/lib/tracking/load';
import { CustomersClient, type CustomerRow } from './client';

export const metadata = { title: 'Customers' };
export default async function CustomersPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ segment?: string }> }) {
  const { projectId } = await params;
  const { segment } = await searchParams;
  const { userId, project } = await loadProject(projectId);
  const [{ customers, error, needsMigration }, { orders, error: oErr }] = await Promise.all([loadCustomers(projectId), loadOrders(projectId)]);
  const [{ segments: custom }, { site }, checkoutEvents] = await Promise.all([loadCustomSegments(projectId), loadSite(projectId), loadCheckoutEvents(projectId)]);
  const trackingOn = !!site?.enabled;
  const today = localISO(new Date(), project.timezone), by = groupByCustomer(orders);
  const { members } = segmentMembership(customers, orders, custom, today, abandonedIds(checkoutEvents, orders));
  const segOptions = [...DEFAULT_SEGMENTS.filter((d) => d.available || (d.key === 'abandoned_cart' && trackingOn)).map((d) => ({ key: d.key, name: d.name })), ...custom.map((c) => ({ key: `custom:${c.id}`, name: c.name }))];
  const rows: CustomerRow[] = customers.map((c) => {
    const m = customerMetrics(by.get(c.id) ?? [], OPT, today);
    return { id: c.id, name: c.name, email: c.email, phone: c.phone, city: c.city, source: c.source, tags: c.tags, emailConsent: c.email_marketing_consent, whatsappConsent: c.whatsapp_marketing_consent,
      archived: !!c.deleted_at, createdAt: c.created_at, emailNorm: c.email_normalized, phoneNorm: c.phone_normalized,
      segs: segOptions.filter((o) => members.get(o.key)?.has(c.id)).map((o) => o.key), orders: m.totalOrders, sales: m.successfulOrders, netRevenue: m.netRevenue, profit: m.profit, lastOrder: m.lastOrderDate, lifecycle: m.lifecycle };
  });
  const hasStore = true;
  return <CustomersClient userId={userId} projectId={projectId} currency={project.currency} rows={rows} needsMigration={needsMigration} error={error ?? oErr} hasStore={hasStore} segments={segOptions} initialSegment={segOptions.some((o) => o.key === segment) ? segment! : 'all'} />;
}
