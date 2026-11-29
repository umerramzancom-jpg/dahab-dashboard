import { loadCore } from '@/lib/load';
import { UnitEconomicsClient } from './client';
export default async function Page() { return <UnitEconomicsClient {...(await loadCore())} />; }
