import { requireUser } from '@/lib/load';
/** Auth guard for everything signed-in. The visible chrome is added by the nested layouts. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireUser();
  return <>{children}</>;
}
