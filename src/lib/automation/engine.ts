// The automation engine: starts runs from events, executes steps (messages, waits, conditions), retries failures, and scans for triggers that have no webhook.
// Safety rules that live here: nothing in the past is replayed when a workflow is switched on (it only reacts to things that happen afterwards); every run and message has a fixed key;
// a step that cannot run is retried later, a message that is not allowed (no consent, no permission) is recorded as skipped and the run goes on.
import type { SupabaseClient } from '@supabase/supabase-js';
import { orderSummary } from '../email/transactional.ts';
import { processQueue as emailProcess, type EmailDeps } from '../email/service.ts';
import { processQueue as waProcess, type WaDeps } from '../whatsapp/service.ts';
import { evalCheck, orderStatusGroup, type CustomerState, type Step } from './steps.ts';

export interface AutoDeps { admin: SupabaseClient; email: EmailDeps; wa: WaDeps; members: (projectId: string, segmentKey: string) => Promise<{ id: string; orders: number }[]>; now?: () => Date }
export interface Workflow { id: string; user_id: string; project_id: string; name: string; trigger: string; trigger_value: string | null; steps: Step[]; cap_days: number; status: string; enabled_at: string | null; baseline_done: boolean }
export interface Run { id: string; project_id: string; workflow_id: string; customer_id: string | null; context: Record<string, string>; step_index: number; started_at: string; attempts: number }
const WF_COLS = 'id,user_id,project_id,name,trigger,trigger_value,steps,cap_days,status,enabled_at,baseline_done';
const nowOf = (d: AutoDeps) => (d.now ?? (() => new Date()))();
const RECENT_MS = 48 * 3600_000;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function storeInfo(d: AutoDeps, projectId: string) {
  const { data: p } = await d.admin.from('projects').select('name').eq('id', projectId).maybeSingle();
  const { data: i } = await d.admin.from('integrations').select('external_account_id,config').eq('project_id', projectId).eq('provider', 'woocommerce').neq('status', 'disconnected').limit(1).maybeSingle();
  const base = ((i?.config ?? {}) as { store_base_url?: string }).store_base_url ?? (i?.external_account_id ? `https://${i.external_account_id}` : '');
  return { name: String((p as { name?: string } | null)?.name ?? 'Our store'), cartUrl: base ? base.replace(/\/$/, '') + '/cart' : '' };
}
async function enqueue(d: AutoDeps, wf: string, customer: string | null, key: string, context: Record<string, string>, status: 'active' | 'baseline' = 'active'): Promise<boolean> {
  const { data, error } = await d.admin.rpc('automation_enqueue_run', { p_workflow: wf, p_customer: customer, p_key: key, p_context: context, p_status: status });
  if (error) throw new Error(error.message);
  return !!data;
}
async function activeWorkflows(d: AutoDeps, projectId: string | null, triggers: string[]): Promise<Workflow[]> {
  let q = d.admin.from('automation_workflows').select(WF_COLS).eq('status', 'active').in('trigger', triggers);
  if (projectId) q = q.eq('project_id', projectId);
  const { data } = await q.limit(200);
  return (data ?? []) as Workflow[];
}

/** A WooCommerce order changed (signed webhook). Starts runs for workflows that listen for it. Never throws: a problem here must not fail the order webhook. */
export async function triggerOrder(d: AutoDeps, projectId: string, order: Record<string, unknown>, currency: string): Promise<{ started: number }> {
  try {
    const wfs = await activeWorkflows(d, projectId, ['order_placed', 'order_status']);
    if (wfs.length === 0) return { started: 0 };
    const store = await storeInfo(d, projectId), s = orderSummary(order, { storeName: store.name, currency, cartUrl: store.cartUrl });
    if (!s) return { started: 0 };
    const now = nowOf(d).getTime(), recent = (t: number | null) => t !== null && now - t <= RECENT_MS && now - t >= -3600_000;
    const { data: ord } = await d.admin.from('orders').select('customer_id').eq('project_id', projectId).eq('external_id', s.id).limit(1).maybeSingle();
    const customer = (ord as { customer_id?: string } | null)?.customer_id ?? null;
    const dead = ['cancelled', 'failed', 'trash', 'auto-draft', 'draft', 'checkout-draft', 'refunded'].includes(s.status);
    const group = orderStatusGroup(s.status);
    let started = 0;
    for (const wf of wfs) {
      const since = wf.enabled_at ? Date.parse(wf.enabled_at) : Infinity;     // only things that happen after the workflow was switched on
      const jobs: { key: string; vars: Record<string, string>; at: number }[] = [];
      if (wf.trigger === 'order_placed' && !dead && recent(s.createdMs) && (s.createdMs ?? 0) >= since) jobs.push({ key: `order:${s.id}:placed`, vars: s.vars, at: s.createdMs! });
      if (wf.trigger === 'order_status' && recent(s.modifiedMs) && (s.modifiedMs ?? 0) >= since) {
        if (wf.trigger_value === 'refunded') {
          if (s.refundIds.length) for (const rid of s.refundIds) jobs.push({ key: `order:${s.id}:refund:${rid}`, vars: { ...s.vars, ...s.refundVars[rid] }, at: s.modifiedMs! });
          else if (group === 'refunded') jobs.push({ key: `order:${s.id}:refunded`, vars: s.vars, at: s.modifiedMs! });
        } else if (group && group === wf.trigger_value) jobs.push({ key: `order:${s.id}:status:${group}`, vars: s.vars, at: s.modifiedMs! });
      }
      for (const j of jobs) if (await enqueue(d, wf.id, customer, j.key, { ...j.vars, _since: new Date(j.at).toISOString() })) started++;
    }
    if (started) await processRuns(d, { projectId, limit: 20, deadline: Date.now() + 15_000 });
    return { started };
  } catch (e) { console.error('[automation] order trigger failed:', msg(e)); return { started: 0 }; }
}

async function customerVars(d: AutoDeps, projectId: string, rows: { id: string; name: string | null; email: string | null }[]) {
  const store = await storeInfo(d, projectId);
  return new Map(rows.map((c) => [c.id, { customer_name: c.name?.trim() || 'there', customer_email: c.email ?? '', store_name: store.name, cart_url: store.cartUrl, product_name: '' } as Record<string, string>]));
}

/** Triggers without a webhook: new customers, left checkouts, and customers entering a segment. Safe to run as often as you like. */
export async function scanTriggers(d: AutoDeps, deadline: number): Promise<{ started: number; baselined: number }> {
  const out = { started: 0, baselined: 0 };
  const wfs = await activeWorkflows(d, null, ['customer_created', 'cart_abandoned', 'segment_entered']);
  for (const wf of wfs) {
    if (Date.now() > deadline) break;
    const enabledAt = wf.enabled_at ?? nowOf(d).toISOString();
    try {
      if (wf.trigger === 'customer_created') {
        const { data } = await d.admin.from('customers').select('id,name,email,created_at').eq('project_id', wf.project_id).is('deleted_at', null).gte('created_at', enabledAt).order('created_at').limit(300);
        const rows = (data ?? []) as { id: string; name: string | null; email: string | null }[], vars = await customerVars(d, wf.project_id, rows);
        for (const c of rows) if (await enqueue(d, wf.id, c.id, `cust:${c.id}`, vars.get(c.id)!)) out.started++;
      } else if (wf.trigger === 'cart_abandoned') {
        const now = nowOf(d).getTime(), from = Math.max(Date.parse(enabledAt), now - 7 * 86400_000), to = now - 30 * 60_000;     // left at least 30 minutes ago, within a week
        const { data } = await d.admin.from('tracking_events').select('customer_id,occurred_at,type').eq('project_id', wf.project_id).in('type', ['checkout_started', 'checkout_abandoned']).not('customer_id', 'is', null)
          .gte('occurred_at', new Date(from).toISOString()).lte('occurred_at', new Date(to).toISOString()).order('occurred_at', { ascending: false }).limit(2000);
        const latest = new Map<string, string>();
        for (const e of (data ?? []) as { customer_id: string; occurred_at: string }[]) if (!latest.has(e.customer_id)) latest.set(e.customer_id, e.occurred_at);
        const cands = [...latest.entries()].slice(0, 200).map(([id, at]) => ({ id, at, key: `cart:${id}:${at.slice(0, 10)}` }));
        if (cands.length === 0) continue;
        const { data: have } = await d.admin.from('automation_runs').select('trigger_key').eq('workflow_id', wf.id).in('trigger_key', cands.map((c) => c.key));
        const seen = new Set(((have ?? []) as { trigger_key: string }[]).map((r) => r.trigger_key));
        const fresh = cands.filter((c) => !seen.has(c.key)); if (fresh.length === 0) continue;
        const { data: cu } = await d.admin.from('customers').select('id,name,email').eq('project_id', wf.project_id).is('deleted_at', null).in('id', fresh.map((c) => c.id));
        const vars = await customerVars(d, wf.project_id, (cu ?? []) as { id: string; name: string | null; email: string | null }[]);
        for (const c of fresh) {
          const v = vars.get(c.id); if (!v) continue;
          const { data: st } = await d.admin.rpc('automation_customer_state', { p_customer: c.id, p_since: c.at });
          if ((st as CustomerState | null)?.purchased_since) continue;             // bought after leaving: nothing to recover (not recorded, so a later checkout still counts)
          if (await enqueue(d, wf.id, c.id, c.key, { ...v, _since: c.at })) out.started++;
        }
      } else if (wf.trigger === 'segment_entered' && wf.trigger_value) {
        const members = await d.members(wf.project_id, wf.trigger_value);
        const keyOf = (m: { id: string; orders: number }) => `seg:${wf.trigger_value}:${m.id}:${m.orders}`;
        const { data: have } = await d.admin.from('automation_runs').select('trigger_key').eq('workflow_id', wf.id).like('trigger_key', 'seg:%').limit(50000);
        const seen = new Set(((have ?? []) as { trigger_key: string }[]).map((r) => r.trigger_key));
        const fresh = members.filter((m) => !seen.has(keyOf(m)));
        const batch = fresh.slice(0, wf.baseline_done ? 200 : 300);
        const { data: cu } = batch.length ? await d.admin.from('customers').select('id,name,email').eq('project_id', wf.project_id).is('deleted_at', null).in('id', batch.map((m) => m.id)) : { data: [] };
        const vars = await customerVars(d, wf.project_id, (cu ?? []) as { id: string; name: string | null; email: string | null }[]);
        for (const m of batch) {
          const v = vars.get(m.id); if (!v) continue;
          if (!wf.baseline_done) { if (await enqueue(d, wf.id, m.id, keyOf(m), v, 'baseline')) out.baselined++; }     // people already in the segment are recorded, never messaged
          else if (await enqueue(d, wf.id, m.id, keyOf(m), v)) out.started++;
        }
        if (!wf.baseline_done && fresh.length <= batch.length) await d.admin.from('automation_workflows').update({ baseline_done: true }).eq('id', wf.id);
      }
    } catch (e) { console.error(`[automation] scan failed for ${wf.id}:`, msg(e)); }
  }
  return out;
}

/** Runs the steps of one claimed run until it waits, finishes or stops. Messages are queued here and delivered afterwards. */
async function executeRun(d: AutoDeps, run: Run, wf: Workflow): Promise<{ queued: boolean }> {
  const log = (i: number, kind: string, outcome: string, detail: string) => d.admin.rpc('automation_log', { p_run: run.id, p_step: i, kind, p_outcome: outcome, p_detail: detail });
  const steps = Array.isArray(wf.steps) ? wf.steps : [];
  const ctx = run.context ?? {}, since = ctx._since ?? run.started_at;
  const vars: Record<string, string> = Object.fromEntries(Object.entries(ctx).filter(([k]) => !k.startsWith('_')));
  let i = run.step_index, queued = false;
  while (i < steps.length) {
    const s = steps[i];
    if (s.type === 'wait') {
      const next = new Date(nowOf(d).getTime() + s.minutes * 60_000);
      await log(i, 'wait', 'waiting', `Waiting until ${next.toISOString()}`);
      await d.admin.rpc('automation_advance', { p_run: run.id, p_step: i + 1, p_next: next.toISOString(), p_status: 'active', p_reason: null });
      return { queued };
    }
    if (s.type === 'condition') {
      const { data, error } = await d.admin.rpc('automation_customer_state', { p_customer: run.customer_id, p_since: since });
      if (error) throw new Error(error.message);
      const ok = evalCheck(s, data as CustomerState);
      if (ok) { await log(i, 'condition', 'ok', 'Condition met'); i += 1; continue; }
      if (s.on_false === 'stop') { await log(i, 'condition', 'stopped', 'Condition not met, run stopped'); await d.admin.rpc('automation_advance', { p_run: run.id, p_step: i, p_next: null, p_status: 'stopped', p_reason: 'condition_not_met' }); return { queued }; }
      await log(i, 'condition', 'skipped', 'Condition not met, next step skipped'); i += 2; continue;
    }
    const key = `a:${run.id}:${i}`;
    if (s.type === 'email') {
      const { data, error } = await d.admin.rpc('email_queue_automation', { p_project: run.project_id, p_customer: run.customer_id, p_to: vars.customer_email ?? '', p_template: s.template_id, p_kind: s.purpose, p_key: key, p_vars: vars, p_automation: wf.id });
      if (error) { if (/Template not found/.test(error.message)) { await log(i, 'email', 'failed', 'The email template was deleted'); i += 1; continue; } throw new Error(error.message); }
      const r = data as { queued: boolean; skip_reason: string | null; duplicate: boolean };
      await log(i, 'email', r.queued || r.duplicate ? 'ok' : 'skipped', r.queued ? 'Email queued' : r.duplicate ? 'Already queued' : `Not sent: ${r.skip_reason}`); queued ||= r.queued;
    } else if (s.type === 'whatsapp') {
      const { data: t } = await d.admin.from('whatsapp_templates').select('category').eq('id', s.template_id).maybeSingle();
      if (!t) { await log(i, 'whatsapp', 'failed', 'The WhatsApp template was deleted'); i += 1; continue; }
      const kind = (t as { category: string }).category === 'MARKETING' ? 'promotional' : 'transactional';
      const { data, error } = await d.admin.rpc('wa_queue_automation', { p_project: run.project_id, p_customer: run.customer_id, p_template: s.template_id, p_kind: kind, p_key: key, p_vars: { ...vars, _params: s.params }, p_automation: wf.id });
      if (error) { if (/Template not found/.test(error.message)) { await log(i, 'whatsapp', 'failed', 'The WhatsApp template was deleted'); i += 1; continue; } throw new Error(error.message); }
      const r = data as { queued: boolean; skip_reason: string | null; duplicate: boolean };
      await log(i, 'whatsapp', r.queued || r.duplicate ? 'ok' : 'skipped', r.queued ? 'WhatsApp message queued' : r.duplicate ? 'Already queued' : `Not sent: ${r.skip_reason}`); queued ||= r.queued;
    }
    i += 1;
  }
  await log(Math.min(i, steps.length), 'end', 'ok', 'Finished');
  await d.admin.rpc('automation_advance', { p_run: run.id, p_step: steps.length, p_next: null, p_status: 'completed', p_reason: null });
  return { queued };
}

/** Takes due runs and executes them, then delivers the messages they queued. A run that errors is retried later (3 tries), never lost. */
export async function processRuns(d: AutoDeps, o: { projectId?: string | null; limit: number; deadline: number }): Promise<{ ran: number; failed: number }> {
  const out = { ran: 0, failed: 0 }, wfs = new Map<string, Workflow | null>(), touched = new Set<string>();
  while (out.ran + out.failed < o.limit && Date.now() < o.deadline) {
    const { data, error } = await d.admin.rpc('automation_claim_runs', { p_limit: Math.min(10, o.limit - out.ran - out.failed), p_project: o.projectId ?? null });
    if (error) throw new Error(error.message);
    const runs = (data ?? []) as Run[]; if (runs.length === 0) break;
    for (const run of runs) {
      try {
        if (!wfs.has(run.workflow_id)) { const { data: w } = await d.admin.from('automation_workflows').select(WF_COLS).eq('id', run.workflow_id).maybeSingle(); wfs.set(run.workflow_id, (w as Workflow | null)); }
        const wf = wfs.get(run.workflow_id);
        if (!wf) { await d.admin.rpc('automation_advance', { p_run: run.id, p_step: run.step_index, p_next: null, p_status: 'stopped', p_reason: 'workflow_deleted' }); continue; }
        const r = await executeRun(d, run, wf); out.ran++; if (r.queued) touched.add(run.project_id);
      } catch (e) { out.failed++; await d.admin.rpc('automation_log', { p_run: run.id, p_step: run.step_index, kind: 'error', p_outcome: 'failed', p_detail: msg(e) }); await d.admin.rpc('automation_fail', { p_run: run.id, p_error: msg(e) }); }
    }
  }
  for (const pid of touched) {
    try { await emailProcess(d.email, pid, { limit: 100, deadline: Math.min(o.deadline + 10_000, Date.now() + 20_000) }); } catch (e) { console.error('[automation] email delivery failed:', msg(e)); }
    try { await waProcess(d.wa, pid, { limit: 100, deadline: Math.min(o.deadline + 10_000, Date.now() + 20_000) }); } catch (e) { console.error('[automation] whatsapp delivery failed:', msg(e)); }
  }
  return out;
}

/** Scheduled job: look for new triggers, then run everything that is due. */
export async function runDueAutomations(d: AutoDeps, deadline: number) {
  const scan = await scanTriggers(d, deadline - 8000).catch((e) => { console.error('[automation] scan failed:', msg(e)); return { started: 0, baselined: 0 }; });
  const runs = await processRuns(d, { limit: 200, deadline: deadline - 2000 }).catch((e) => { console.error('[automation] runs failed:', msg(e)); return { ran: 0, failed: 0 }; });
  return { ...scan, ...runs };
}
