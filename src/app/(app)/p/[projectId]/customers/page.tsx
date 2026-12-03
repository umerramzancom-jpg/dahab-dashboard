import { loadProject } from '@/lib/load';
import { loadOrders } from '@/lib/load-orders';
import { loadCustomers } from '@/lib/crm/load';
import { customerMetrics, groupByCustomer } from '@/lib/crm/metrics';
import { localISO } from '@/lib/dates';
import { OPT } from '@/lib/ai/snapshot';
import { CustomersClient, type CustomerRow } from './client';

export const metadata = { title: 'Customers' };
export default async function CustomersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId, project } = await loadProject(projectId);
  const [{ customers, error, needsMigration }, { orders, error: oErr }] = await Promise.all([loadCustomers(projectId), loadOrders(projectId)]);
  const today = localISO(new Date(), project.timezone), by = groupByCustomer(orders);
  const rows: CustomerRow[] = customers.map((c) => {
    const m = customerMetrics(by.get(c.id) ?? [], OPT, today);
    return { id: c.id, name: c.name, email: c.email, phone: c.phone, city: c.city, source: c.source, tags: c.tags, emailConsent: c.email_marketing_consent, whatsappConsent: c.whatsapp_marketing_consent,
      archived: !!c.deleted_at, createdAt: c.created_at, emailNorm: c.email_normalized, phoneNorm: c.phone_normalized,
      orders: m.totalOrders, sales: m.successfulOrders, netRevenue: m.netRevenue, profit: m.profit, lastOrder: m.lastOrderDate, lifecycle: m.lifecycle };
  });
  const hasStore = true;
  return <CustomersClient userId={userId} projectId={projectId} currency={project.currency} rows={rows} needsMigration={needsMigration} error={error ?? oErr} hasStore={hasStore} />;
}
