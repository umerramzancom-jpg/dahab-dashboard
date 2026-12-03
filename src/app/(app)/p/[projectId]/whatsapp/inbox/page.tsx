import { loadProject } from '@/lib/load';
import { loadWaConnection, loadWaMessages, loadWaThreads } from '@/lib/whatsapp/load';
import { InboxClient } from './client';

export const metadata = { title: 'WhatsApp conversations' };
export default async function InboxPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ p?: string }> }) {
  const { projectId } = await params;
  const { p } = await searchParams;
  await loadProject(projectId);
  const [t, conn] = await Promise.all([loadWaThreads(projectId), loadWaConnection(projectId)]);
  const phone = t.threads.find((x) => x.phone === p)?.phone ?? null;
  const open = phone ? await loadWaMessages(projectId, { phone }) : { messages: [], windowOpen: false };
  return <InboxClient projectId={projectId} threads={t.threads} selected={phone} messages={open.messages} windowOpen={open.windowOpen} connected={conn.conn?.status === 'connected'} needsMigration={t.needsMigration || conn.needsMigration} error={t.error} />;
}
