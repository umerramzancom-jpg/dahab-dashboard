import 'server-only';
import { runModel } from '@/lib/ai/replicate';
import { ServiceError } from '@/lib/integrations/service-errors';
import { buildInsightPrompt, buildTemplatePrompt, INSIGHT_SYSTEM, parseTemplateDraft, parseTemplateRequest, spinFacts, TEMPLATE_SYSTEM, type WinRow } from '@/lib/spin/ai';

import { gate, wrap } from './ai-gate';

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
