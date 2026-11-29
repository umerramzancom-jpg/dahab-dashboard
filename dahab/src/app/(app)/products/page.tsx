import { loadCore } from '@/lib/load';
import { ProductsClient } from './products-client';
export default async function ProductsPage() {
  const d = await loadCore();
  return <ProductsClient {...d} />;
}
