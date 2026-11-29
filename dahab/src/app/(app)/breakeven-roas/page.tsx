import { loadCore } from '@/lib/load';
import { BreakevenClient } from './client';
export default async function Page() { return <BreakevenClient {...(await loadCore())} />; }
