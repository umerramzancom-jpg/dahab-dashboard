import 'server-only';
import { adminClient } from './admin';
import { aiEnv } from './env';
import { AiError } from '@/lib/ai/replicate';
import { ServiceError } from '@/lib/integrations/service-errors';
import { UUID_RE } from '@/lib/project';

/** Shared by every AI feature: the AI must be configured, the project must be the caller's, and all AI features share one hourly limit. */
const LIMIT = 20;
const FAIL: Record<string, number> = { not_configured: 503, rate_limited: 503, timeout: 504 };
export async function gate(userId: string, projectId: string, opt: { key?: string; limit?: number } = {}) {
  const LIM = opt.limit ?? LIMIT;
  const cfg = aiEnv();
  if (!cfg) throw new ServiceError('not_configured', 'The AI Advisor is not set up on this server yet. Add REPLICATE_API_TOKEN to the server environment and redeploy.', 503);
  if (!UUID_RE.test(projectId)) throw new ServiceError('not_found', 'Project not found', 404);
  const admin = adminClient();
  const { data: p } = await admin.from('projects').select('id,name').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!p) throw new ServiceError('not_found', 'Project not found', 404);
  const { data: ok, error } = await admin.rpc('rate_limit_hit', { p_key: `${opt.key ?? 'ai'}:${userId}`, p_limit: LIM, p_window_seconds: 3600 });
  if (error) throw new ServiceError('internal', 'Could not check usage limits. Please try again.', 500);
  if (!ok) throw new ServiceError('rate_limited', `You have reached the limit of ${LIM} AI requests per hour. Please try again later.`, 429);
  return { cfg, admin, name: (p as { name: string }).name };
}
export const wrap = (e: unknown): never => { if (e instanceof AiError) throw new ServiceError(e.kind === 'not_configured' ? 'not_configured' : 'internal', e.message, FAIL[e.kind] ?? 502); throw e; };
