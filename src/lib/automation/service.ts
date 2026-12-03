// Owner actions for automations: create (blank or from a starter), save, switch on or off, delete, retry or stop a run. Everything is validated here; the browser cannot write these tables.
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_SEGMENTS } from '../crm/segments.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { STARTERS, TX_EVENT_FOR, readiness, validateWorkflow, type Step, type ValidationCtx } from './steps.ts';

export interface OwnerDeps { admin: SupabaseClient; now?: () => Date }
const bad = (m: string, status = 400) => new ServiceError('invalid_input', m, status);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownProject(d: OwnerDeps, userId: string, projectId: string) {
  const { data } = await d.admin.from('projects').select('id').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Project not found', 404);
}
async function ownWorkflow(d: OwnerDeps, userId: string, id: string) {
  if (!UUID.test(id)) throw new ServiceError('not_found', 'Automation not found', 404);
  const { data } = await d.admin.from('automation_workflows').select('id,project_id,name,trigger,trigger_value,steps,cap_days,status').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Automation not found', 404);
  return data as { id: string; project_id: string; name: string; trigger: string; trigger_value: string | null; steps: Step[]; cap_days: number; status: string };
}
export async function validationCtx(d: OwnerDeps, projectId: string): Promise<ValidationCtx> {
  const [e, w, s] = await Promise.all([
    d.admin.from('email_templates').select('id,kind').eq('project_id', projectId),
    d.admin.from('whatsapp_templates').select('id,status,supported,category,param_count').eq('project_id', projectId),
    d.admin.from('customer_segments').select('id').eq('project_id', projectId)]);
  return {
    emailTemplates: new Map(((e.data ?? []) as { id: string; kind: string }[]).map((t) => [t.id, { kind: t.kind }])),
    waTemplates: new Map(((w.data ?? []) as { id: string; status: string; supported: boolean; category: string; param_count: number }[]).map((t) => [t.id, t])),
    segmentKeys: new Set([...DEFAULT_SEGMENTS.filter((x) => x.key !== 'all' && x.available).map((x) => x.key), ...((s.data ?? []) as { id: string }[]).map((x) => `custom:${x.id}`)]),
  };
}
const wrap = <T,>(fn: () => T): T => { try { return fn(); } catch (e) { throw bad((e as Error).message); } };

export async function createWorkflow(d: OwnerDeps, userId: string, v: { projectId: string; starter?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const ctx = await validationCtx(d, v.projectId);
  let base: { name: string; trigger: string; trigger_value: string | null; cap_days: number; steps: Record<string, unknown>[]; template_key: string | null };
  if (v.starter) {
    const st = STARTERS.find((x) => x.key === String(v.starter));
    if (!st) throw bad('Unknown starter.'); if (!st.available) throw bad(st.unavailable ?? 'This starter is not available.');
    let emailId = '';
    if (st.emailStarter) { const { data } = await d.admin.from('email_templates').select('id').eq('project_id', v.projectId).eq('kind', 'promotional').eq('name', st.emailStarter).limit(1).maybeSingle(); emailId = (data as { id?: string } | null)?.id ?? ''; }
    base = { name: st.name, trigger: st.trigger, trigger_value: st.trigger_value, cap_days: st.cap_days, template_key: st.key, steps: st.steps.map((s) => (s.type === 'email' ? { ...s, template_id: emailId } : s.type === 'whatsapp' ? { ...s, template_id: '', params: [] } : s)) };
  } else base = { name: 'New automation', trigger: 'order_status', trigger_value: 'completed', cap_days: 0, steps: [], template_key: null };
  const clean = wrap(() => validateWorkflow(base, ctx));
  const { data, error } = await d.admin.from('automation_workflows').insert({ user_id: userId, project_id: v.projectId, template_key: base.template_key, ...clean, status: 'draft' }).select('id').single();
  if (error || !data) throw new ServiceError('internal', 'Could not create the automation', 500);
  return { id: (data as { id: string }).id };
}

export async function saveWorkflow(d: OwnerDeps, userId: string, v: { id: string; name?: unknown; trigger?: unknown; trigger_value?: unknown; steps?: unknown; cap_days?: unknown }) {
  const wf = await ownWorkflow(d, userId, v.id), ctx = await validationCtx(d, wf.project_id);
  const clean = wrap(() => validateWorkflow({ name: v.name, trigger: v.trigger, trigger_value: v.trigger_value, steps: v.steps, cap_days: v.cap_days }, ctx, { strict: wf.status === 'active' }));
  // An active automation keeps running with the new steps; changing what starts it is not allowed while it is on (switch it off first).
  if (wf.status === 'active' && (clean.trigger !== wf.trigger || clean.trigger_value !== wf.trigger_value)) throw bad('Switch the automation off before changing what starts it.');
  const { error } = await d.admin.from('automation_workflows').update({ ...clean, ...(clean.trigger !== wf.trigger || clean.trigger_value !== wf.trigger_value ? { baseline_done: false } : {}) }).eq('id', wf.id);
  if (error) throw new ServiceError('internal', 'Could not save the automation', 500);
  return { saved: true };
}

/** Switch on, pause or return to draft. Switching on needs every step complete, the channels connected, and records the moment: only later events start runs. */
export async function setWorkflowStatus(d: OwnerDeps, userId: string, v: { id: string; status: unknown }) {
  const wf = await ownWorkflow(d, userId, v.id), status = String(v.status ?? '');
  if (!['active', 'paused', 'draft'].includes(status)) throw bad('Unknown status.');
  if (status === wf.status) return { status, warnings: [] as string[] };
  const warnings: string[] = [];
  if (status === 'active') {
    const ctx = await validationCtx(d, wf.project_id);
    const clean = wrap(() => validateWorkflow(wf, ctx, { strict: true }));
    const problems = readiness(clean.steps, ctx); if (problems.length) throw bad(problems[0]);
    const hasEmail = clean.steps.some((s) => s.type === 'email'), hasWa = clean.steps.some((s) => s.type === 'whatsapp');
    if (hasEmail) {
      const { data: c } = await d.admin.from('email_connections').select('status,postal_address').eq('project_id', wf.project_id).maybeSingle();
      const ec = c as { status: string; postal_address: string | null } | null;
      if (ec?.status !== 'connected') throw bad('Connect your email provider first (Email settings).');
      if (clean.steps.some((s) => s.type === 'email' && s.purpose === 'promotional') && !ec.postal_address) throw bad('Add your business postal address in Email settings. Promotional emails must show it.');
    }
    if (hasWa) { const { data: c } = await d.admin.from('whatsapp_connections').select('status').eq('project_id', wf.project_id).maybeSingle(); if ((c as { status?: string } | null)?.status !== 'connected') throw bad('Connect WhatsApp first (WhatsApp settings).'); }
    if (wf.trigger === 'cart_abandoned') { const { data: t } = await d.admin.from('tracking_sites').select('enabled').eq('project_id', wf.project_id).maybeSingle(); if (!(t as { enabled?: boolean } | null)?.enabled) throw bad('Abandoned-cart automations need website tracking. Set it up under Customers, Website tracking.'); }
    // possible duplicates with the order messages Andaza already sends
    const ev = wf.trigger === 'order_placed' ? TX_EVENT_FOR.placed : wf.trigger === 'order_status' ? TX_EVENT_FOR[wf.trigger_value ?? ''] : null;
    if (ev) {
      if (clean.steps.some((s) => s.type === 'email' && s.purpose === 'transactional')) { const { data } = await d.admin.from('email_templates').select('id').eq('project_id', wf.project_id).eq('event', ev).eq('enabled', true).limit(1); if ((data ?? []).length) warnings.push('Order emails for this event are also switched on in Email, Templates. Customers may receive two emails.'); }
      if (hasWa) { const { data } = await d.admin.from('whatsapp_rules').select('id').eq('project_id', wf.project_id).eq('event', ev).eq('enabled', true).limit(1); if ((data ?? []).length) warnings.push('A WhatsApp order notification for this event is also switched on in WA templates. Customers may receive two messages.'); }
    }
  }
  const patch: Record<string, unknown> = { status };
  if (status === 'active' && wf.status !== 'paused') { patch.enabled_at = (d.now ?? (() => new Date()))().toISOString(); patch.baseline_done = false; }   // resuming a paused one keeps its start time; a fresh start never replays the past
  const { error } = await d.admin.from('automation_workflows').update(patch).eq('id', wf.id);
  if (error) throw new ServiceError('internal', 'Could not change the status', 500);
  return { status, warnings };
}
export async function deleteWorkflow(d: OwnerDeps, userId: string, v: { id: string }) {
  const wf = await ownWorkflow(d, userId, v.id);
  await d.admin.from('automation_workflows').delete().eq('id', wf.id);
  return { deleted: true };
}
async function ownRun(d: OwnerDeps, userId: string, id: string) {
  if (!UUID.test(id)) throw new ServiceError('not_found', 'Run not found', 404);
  const { data } = await d.admin.from('automation_runs').select('id').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Run not found', 404);
}
export async function retryRun(d: OwnerDeps, userId: string, v: { runId: string }) {
  await ownRun(d, userId, v.runId);
  const { data } = await d.admin.rpc('automation_retry', { p_run: v.runId });
  if (!data) throw bad('Only failed runs can be retried.', 409);
  return { retried: true };
}
export async function stopRun(d: OwnerDeps, userId: string, v: { runId: string }) {
  await ownRun(d, userId, v.runId);
  const { data } = await d.admin.rpc('automation_stop', { p_run: v.runId, p_reason: 'stopped by owner' });
  if (!data) throw bad('Only running automations can be stopped.', 409);
  return { stopped: true };
}
