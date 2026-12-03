import { handle } from '@/lib/server/api';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;               // one request syncs for at most ~40 seconds, then reports progress; the page calls again until done
export const POST = (req: Request, c: { params: Promise<{ id: string }> }) => handle(req, async ({ userId, body }) => {
  const mode = body.mode === 'full' ? 'full' : 'incremental';
  return integrationService().sync({ userId, integrationId: (await c.params).id, mode, trigger: mode === 'full' ? 'full' : 'manual', budgetMs: 40_000 });
});
