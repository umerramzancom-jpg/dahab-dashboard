import 'server-only';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { adminClient } from './admin';
import { aiEnv } from './env';
import { AiError, runModel } from '@/lib/ai/replicate';
import { buildSnapshot } from '@/lib/ai/snapshot';
import { buildPrompt, SYSTEM, TASKS, MAX_QUESTION, type Task, type Turn } from '@/lib/ai/prompts';
import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { localISO } from '@/lib/dates';
import { UUID_RE } from '@/lib/project';

const NO_STORE = { 'cache-control': 'no-store' };
const out = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });
const HOURLY_LIMIT = 20;

function sameOrigin(req: Request): boolean {
  if (req.headers.get('sec-fetch-site') === 'same-origin') return true;
  const origin = req.headers.get('origin'), host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}
const STATUS: Record<string, number> = { not_configured: 503, auth: 502, billing: 502, not_found: 502, rejected: 502, rate_limited: 503, server: 502, network: 502, timeout: 504, empty: 502, invalid_response: 502, failed: 502 };

export function parseHistory(v: unknown): Turn[] {
  if (!Array.isArray(v)) return [];
  return v.slice(-8).flatMap((t) => (t && typeof t === 'object' && ((t as Turn).role === 'user' || (t as Turn).role === 'assistant') && typeof (t as Turn).content === 'string' ? [{ role: (t as Turn).role, content: (t as Turn).content.slice(0, 4000) }] : []));
}

export async function handleAsk(req: Request): Promise<NextResponse> {
  try {
    if (!sameOrigin(req)) return out({ error: 'Cross-site requests are not allowed', code: 'forbidden' }, 403);
    const cfg = aiEnv();
    if (!cfg) return out({ error: 'The AI Advisor is not set up on this server yet. Add REPLICATE_API_TOKEN to the server environment and redeploy.', code: 'not_configured' }, 503);
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return out({ error: 'Please log in again', code: 'unauthorized' }, 401);
    const text = await req.text();
    if (text.length > 64 * 1024) return out({ error: 'Request too large', code: 'too_large' }, 413);
    let b: Record<string, unknown>;
    try { const p = JSON.parse(text); if (!p || typeof p !== 'object' || Array.isArray(p)) throw 0; b = p; } catch { return out({ error: 'Invalid request', code: 'invalid_input' }, 400); }
    const projectId = String(b.projectId ?? ''), task = b.task as Task, days = Number(b.days) as 7 | 30 | 90;
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!UUID_RE.test(projectId) || !TASKS.includes(task) || ![7, 30, 90].includes(days)) return out({ error: 'Invalid request', code: 'invalid_input' }, 400);
    if (task === 'ask' && (!question || question.length > MAX_QUESTION)) return out({ error: `Type a question (up to ${MAX_QUESTION} characters).`, code: 'invalid_input' }, 400);
    // ownership: the user's own session (RLS) must be able to see the project
    const { data: proj } = await supabase.from('projects').select('id').eq('id', projectId).maybeSingle();
    if (!proj) return out({ error: 'Project not found', code: 'not_found' }, 404);
    // cost control: per-user hourly cap (fails closed)
    try {
      const { data, error } = await adminClient().rpc('rate_limit_hit', { p_key: `ai:${user.id}`, p_limit: HOURLY_LIMIT, p_window_seconds: 3600 });
      if (error) throw error;
      if (!data) return out({ error: `You have reached the limit of ${HOURLY_LIMIT} AI requests per hour. Please try again later.`, code: 'rate_limited' }, 429);
    } catch { return out({ error: 'Could not check usage limits. Please try again.', code: 'internal' }, 500); }

    const core = await loadCore(projectId);
    const [{ orders }, cd] = await Promise.all([loadOrders(projectId), loadCampaignData(projectId)]);
    const snapshot = buildSnapshot({
      project: core.project, today: localISO(new Date(), core.timezone), days, products: core.products,
      globals: core.globals, targets: core.targets, needsMigration: core.needsMigration, campaigns: cd.campaigns, adSets: cd.adSets, ads: cd.ads, metrics: cd.metrics, orders,
    });
    const answer = await runModel(cfg, { system: SYSTEM, prompt: buildPrompt(task, snapshot, question, parseHistory(b.history)), effort: 'low', verbosity: 'medium', maxTokens: 2500 });
    return out({ text: answer, model: cfg.model, period: snapshot.period });
  } catch (e) {
    if (e instanceof AiError) return out({ error: e.message, code: e.kind }, STATUS[e.kind] ?? 502);
    console.error('[ai] unexpected error:', (e as Error).message);
    return out({ error: 'Something went wrong. Please try again.', code: 'internal' }, 500);
  }
}
