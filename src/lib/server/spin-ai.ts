import 'server-only';
import { adminClient } from './admin';
import { aiEnv } from './env';
import { AiError, runModel } from '@/lib/ai/replicate';
import { ServiceError } from '@/lib/integrations/service-errors';
import { buildInsightPrompt, buildTemplatePrompt, INSIGHT_SYSTEM, parseTemplateDraft, parseTemplateRequest, spinFacts, TEMPLATE_SYSTEM, type WinRow } from '@/lib/spin/ai';
import { UUID_RE } from '@/lib/project';

const LIMIT = 20;
const FAIL: Record<string, number> = { not_configured: 503, rate_limited: 503, timeout: 504 };
async function gate(userId: string, projectId: string) {
  const cfg = aiEnv();
  if (!cfg) throw new ServiceError('not_configured', 'The AI Advisor is not set up on this server yet. Add REPLICATE_API_TOKEN to the server environment and redeploy.', 503);
  if (!UUID_RE.test(projectId)) throw new ServiceError('not_found', 'Project not found', 404);
  const admin = adminClient();
  const { data: p } = await admin.from('projects').select('id,name').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!p) throw new ServiceError('not_found', 'Project not found', 404);
  const { data: ok, error } = await admin.rpc('rate_limit_hit', { p_key: `ai:${userId}`, p_limit: LIMIT, p_window_seconds: 3600 });
  if (error) throw new ServiceError('internal', 'Could not check usage limits. Please try again.', 500);
  if (!ok) throw new ServiceError('rate_limited', `You have reached the limit of ${LIMIT} AI requests per hour. Please try again later.`, 429);
  return { cfg, admin, name: (p as { name: string }).name };
}
const wrap = (e: unknown): never => { if (e instanceof AiError) throw new ServiceError(e.kind === 'not_configured' ? 'not_configured' : 'internal', e.message, FAIL[e.kind] ?? 502); throw e; };

/** "Review my wheel": figures computed here, wording by the model. */
export async function spinInsights(userId: string, body: Record<string, unknown>) {
  const projectId = String(body.projectId ?? ''), days = [30, 90].includes(Number(body.days)) ? Number(body.days) : 30;
  const { cfg, admin } = await gate(userId, projectId);
  const [{ data: wins }, { data: s }] = await Promise.all([
    admin.from('spin_wins').select('prize_name,kind,status,won_at,reminded_at,converted_at').eq('project_id', projectId).order('won_at', { ascending: false }).limit(2000),
    admin.from('spin_settings').select('delay_minutes,max_age_hours,enabled').eq('project_id', projectId).maybeSingle()]);
  const facts = spinFacts((wins ?? []) as WinRow[], (s as { delay_minutes: number; max_age_hours: number; enabled: boolean } | null) ?? { delay_minutes: 120, max_age_hours: 72, enabled: false }, days, Date.now());
  if (facts.total === 0) throw new ServiceError('invalid_input', `There are no wheel wins in the last ${days} days to review yet.`, 400);
  try { return { text: await runModel(cfg, { system: INSIGHT_SYSTEM, prompt: buildInsightPrompt(facts), effort: 'low', verbosity: 'medium', maxTokens: 1500 }), facts }; } catch (e) { return wrap(e); }
}

/** "Write my template": a draft that follows Meta's rules, checked here before it is shown. */
export async function spinTemplateDraft(userId: string, body: Record<string, unknown>) {
  const projectId = String(body.projectId ?? '');
  const { cfg, name } = await gate(userId, projectId);
  const req = parseTemplateRequest(body, name);
  let why = '';
  for (let i = 0; i < 2; i++) {
    let raw: string; try { raw = await runModel(cfg, { system: TEMPLATE_SYSTEM, prompt: buildTemplatePrompt(req) + (why ? `\nYour previous answer was rejected: ${why}. Fix that.` : ''), effort: 'low', verbosity: 'low', maxTokens: 900 }); } catch (e) { return wrap(e); }
    const r = parseTemplateDraft(raw); if (r.ok) return { draft: r.draft };
    why = r.why;
  }
  throw new ServiceError('internal', 'The AI wrote a draft that does not meet WhatsApp rules. Please try again.', 502);
}
