import { loadCore } from '@/lib/load';
import { ProductsClient } from './products-client';
export default async function ProductsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const d = await loadCore(projectId);
  return <ProductsClient userId={d.userId} currency={d.currency} products={d.products} error={d.error} />;
}
