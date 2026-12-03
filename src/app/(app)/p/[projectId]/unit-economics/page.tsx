import { loadCore } from '@/lib/load';
import { UnitEconomicsClient } from './client';
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const d = await loadCore(projectId);
  return <UnitEconomicsClient userId={d.userId} currency={d.currency} products={d.products} error={d.error} globals={d.globals} targets={d.targets} needsMigration={d.needsMigration} />;
}
