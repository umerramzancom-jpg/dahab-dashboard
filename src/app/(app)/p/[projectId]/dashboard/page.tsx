import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { loadAcquisition } from '@/lib/tracking/load';
import { loadTouches } from '@/lib/attribution/load-touches';
import { loadSetup } from '@/lib/setup/load';
import { SetupChecklist } from '@/components/setup-checklist';
import { DashboardClient } from './client';
export default async function Dashboard({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const core = await loadCore(projectId);
  const [{ orders, error }, cd, channels, touches, setup] = await Promise.all([loadOrders(projectId), loadCampaignData(projectId), loadAcquisition(projectId), loadTouches(projectId), loadSetup(projectId)]);
  return <><SetupChecklist projectId={projectId} steps={setup} /><DashboardClient touches={touches} products={core.products} globals={core.globals} targets={core.targets} needsMigration={core.needsMigration} currency={core.currency} campaigns={cd.campaigns} adSets={cd.adSets} ads={cd.ads} metrics={cd.metrics} orders={orders} channels={channels} error={core.error ?? error ?? cd.error} /></>;
}
