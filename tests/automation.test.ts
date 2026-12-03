// Automations: step validation, order-status groups, conditions, the engine (triggers, baseline, waits, conditions, skips, retries) and the owner actions, against a fake database.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { CHECKS, STARTERS, evalCheck, orderStatusGroup, readiness, validateWorkflow, type Step, type ValidationCtx } from '../src/lib/automation/steps.ts';
import { processRuns, scanTriggers, triggerOrder, type AutoDeps } from '../src/lib/automation/engine.ts';
import { createWorkflow, saveWorkflow, setWorkflowStatus, retryRun, stopRun } from '../src/lib/automation/service.ts';

const P = '11111111-0000-0000-0000-00000000000a', U = 'aaaaaaaa-0000-0000-0000-00000000000a', C = 'c1000000-0000-0000-0000-000000000001';
const E1 = 'f1000000-0000-0000-0000-000000000001', W1 = 'd1000000-0000-0000-0000-000000000001', W2 = 'd1000000-0000-0000-0000-000000000002', WF = 'a1000000-0000-0000-0000-000000000001';
const ctx = (): ValidationCtx => ({ emailTemplates: new Map([[E1, { kind: 'promotional' }]]), waTemplates: new Map([[W1, { status: 'APPROVED', supported: true, category: 'UTILITY', param_count: 1 }], [W2, { status: 'PENDING', supported: true, category: 'MARKETING', param_count: 0 }]]), segmentKeys: new Set(['vip', 'inactive', 'custom:abc']) });
const wf = (over: Record<string, unknown> = {}) => ({ name: 'Test', trigger: 'order_status', trigger_value: 'completed', cap_days: 0, steps: [{ type: 'email', template_id: E1, purpose: 'promotional' }], ...over });

// ---- status groups, conditions
{
  assert.equal(orderStatusGroup('wc-processing'), 'processing'); assert.equal(orderStatusGroup('completed'), 'completed'); assert.equal(orderStatusGroup('shipped'), 'shipped'); assert.equal(orderStatusGroup('wc-out-for-delivery'), 'shipped');
  assert.equal(orderStatusGroup('wc-delivered'), 'delivered'); assert.equal(orderStatusGroup('undelivered'), null); assert.equal(orderStatusGroup('on-hold'), null); assert.equal(orderStatusGroup('refunded'), 'refunded');
  const st = { found: true, email_subscribed: true, whatsapp_subscribed: false, order_count: 2, purchased_since: false };
  const c = (check: string, value?: number) => evalCheck({ type: 'condition', check: check as never, value, on_false: 'stop' }, st);
  assert.ok(c('no_purchase_since_trigger')); assert.ok(!c('whatsapp_subscribed')); assert.ok(c('email_subscribed')); assert.ok(c('order_count_lte', 2)); assert.ok(!c('order_count_lte', 1)); assert.ok(c('order_count_gte', 2)); assert.ok(!c('order_count_gte', 3));
  assert.ok(!evalCheck({ type: 'condition', check: 'no_purchase_since_trigger', on_false: 'stop' }, { ...st, purchased_since: true }));
  assert.equal(CHECKS.length, 5);
}
// ---- validation
{
  const ok = validateWorkflow(wf(), ctx()); assert.equal(ok.steps.length, 1); assert.equal(ok.trigger_value, 'completed');
  const err = (w: Record<string, unknown>, re: RegExp, strict = false) => assert.throws(() => validateWorkflow(wf(w), ctx(), { strict }), re);
  err({ name: ' ' }, /name/); err({ trigger: 'telepathy' }, /starts/); err({ trigger_value: 'on-hold' }, /status/); err({ trigger: 'segment_entered', trigger_value: 'nope' }, /segment/); err({ cap_days: 400 }, /cap/); err({ cap_days: 1.5 }, /cap/);
  err({ steps: 'x' }, /missing/); err({ steps: Array.from({ length: 11 }, () => ({ type: 'wait', minutes: 1 })) }, /at most 10/);
  err({ steps: [{ type: 'wait', minutes: 0 }, { type: 'email', template_id: E1 }] }, /1 minute/); err({ steps: [{ type: 'wait', minutes: 90 * 1440 + 1 }, { type: 'email', template_id: E1 }] }, /90 days/);
  err({ steps: [{ type: 'email', template_id: E1 }, { type: 'wait', minutes: 5 }] }, /last step/); err({ steps: [{ type: 'email', template_id: E1 }, { type: 'condition', check: 'email_subscribed', on_false: 'stop' }] }, /last step/);
  err({ steps: [{ type: 'condition', check: 'order_count_lte', on_false: 'stop' }, { type: 'email', template_id: E1 }] }, /whole number/); err({ steps: [{ type: 'condition', check: 'bogus', on_false: 'stop' }, { type: 'email', template_id: E1 }] }, /condition/);
  err({ steps: [{ type: 'email', template_id: 'f9999999-0000-0000-0000-000000000009' }] }, /no longer exists/); err({ steps: [{ type: 'email', template_id: '' }] }, /choose an email template/, true);
  assert.equal(validateWorkflow(wf({ steps: [{ type: 'email', template_id: '' }] }), ctx()).steps.length, 1, 'a draft may have an empty template');
  err({ trigger: 'customer_created', trigger_value: null, steps: [{ type: 'email', template_id: E1, purpose: 'transactional' }] }, /only automations that start from an order/);
  validateWorkflow(wf({ steps: [{ type: 'email', template_id: E1, purpose: 'transactional' }] }), ctx());
  err({ steps: [{ type: 'whatsapp', template_id: W1, params: [] }] }, /1 variable/, true); err({ steps: [{ type: 'whatsapp', template_id: W1, params: ['{{custmer_name}}'] }] }, /not recognised/); err({ steps: [{ type: 'whatsapp', template_id: W1, params: [' '] }] }, /needs a value/, true);
  err({ steps: [{ type: 'whatsapp', template_id: 'd9999999-0000-0000-0000-000000000009', params: [] }] }, /no longer exists/); err({ steps: [{ type: 'teleport' }] }, /unknown step/);
  assert.throws(() => validateWorkflow(wf({ steps: [{ type: 'email', template_id: E1 }, { type: 'condition', check: 'email_subscribed', on_false: 'skip_next' }] }), ctx()), /last step/);
  assert.deepEqual(readiness([], ctx()), ['Add at least one email or WhatsApp step.']);
  assert.match(readiness([{ type: 'whatsapp', template_id: W2, params: [] }], ctx())[0], /not approved/); assert.deepEqual(readiness([{ type: 'whatsapp', template_id: W1, params: ['x'] }], ctx()), []);
  for (const s of STARTERS) if (s.available) assert.ok(s.steps.length > 0, s.key);                       // every available starter has steps
  assert.equal(STARTERS.length, 12); assert.equal(STARTERS.find((s) => s.key === 'birthday')!.available, false, 'no birthday data: not offered');
}

// ---- fake database
type Row = Record<string, unknown>;
let seq = 0;
function fake(seed: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = { projects: [{ id: P, user_id: U, name: 'Shop A' }], integrations: [], ...seed };
  const rpcLog: { name: string; args: Row }[] = [], rpcOut: Record<string, (a: Row) => unknown> = {};
  const q = (t: string) => {
    const filters: ((r: Row) => boolean)[] = []; let patch: Row | null = null, ins: Row[] | null = null, del = false, lim = 1e9;
    const run = () => { const rows = (db[t] ??= []);
      if (ins) { const made = ins.map((r) => ({ ...r, id: r.id ?? `b0000000-0000-0000-0000-${String(++seq).padStart(12, '0')}` })); rows.push(...made); return { data: made.map((r) => ({ id: r.id })), error: null, count: null }; }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (del) { db[t] = rows.filter((r) => !hit.includes(r)); return { data: null, error: null, count: null }; }
      if (patch) { hit.forEach((r) => Object.assign(r, patch)); return { data: null, error: null, count: null }; }
      return { data: hit.slice(0, lim), error: null, count: hit.length }; };
    const api: Record<string, unknown> = {
      select: () => api, eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return api; }, neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return api; }, in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return api; },
      is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return api; }, not: (k: string, _op: string, v: unknown) => { filters.push((r) => (r[k] ?? null) !== v); return api; },
      gte: (k: string, v: string) => { filters.push((r) => String(r[k] ?? '') >= v); return api; }, lte: (k: string, v: string) => { filters.push((r) => String(r[k] ?? '') <= v); return api; }, like: (k: string, v: string) => { filters.push((r) => String(r[k] ?? '').startsWith(v.replace('%', ''))); return api; },
      order: () => api, limit: (n: number) => { lim = n; return api; }, insert: (r: Row | Row[]) => { ins = Array.isArray(r) ? r : [r]; return api; }, update: (p: Row) => { patch = p; return api; }, delete: () => { del = true; return api; },
      single: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }), maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
    };
    return api;
  };
  const admin = { from: q, rpc: async (name: string, args: Row) => { rpcLog.push({ name, args }); const f = rpcOut[name]; return { data: f ? f(args) : null, error: null }; } };
  return { db, admin: admin as never, rpcLog, rpcOut };
}
const NOW = new Date('2026-12-03T12:00:00Z');
const deps = (f: ReturnType<typeof fake>, members: AutoDeps['members'] = async () => []): AutoDeps => ({ admin: f.admin, email: { admin: f.admin, keys: { current: randomBytes(32) }, baseUrl: 'https://app.example', audience: async () => [] }, wa: { admin: f.admin, keys: { current: randomBytes(32) }, baseUrl: 'https://app.example', audience: async () => [] }, members, now: () => NOW });
const wfRow = (over: Row = {}): Row => ({ id: WF, user_id: U, project_id: P, name: 'WF', trigger: 'order_status', trigger_value: 'completed', steps: [], cap_days: 0, status: 'active', enabled_at: '2026-12-01T00:00:00Z', baseline_done: true, ...over });
const stamp = (d: Date) => d.toISOString().replace('Z', '');
const order = (over: Record<string, unknown> = {}) => ({ id: 41, number: '41', status: 'completed', total: '4500', date_created_gmt: stamp(new Date(NOW.getTime() - 3600_000)), date_modified_gmt: stamp(new Date(NOW.getTime() - 60_000)), date_completed_gmt: stamp(new Date(NOW.getTime() - 60_000)), billing: { first_name: 'Ayesha', last_name: 'Khan', phone: '0300 1234567', email: 'ayesha@mail.com' }, line_items: [{ name: 'Pendant' }], refunds: [], ...over });
const keysOf = (f: ReturnType<typeof fake>) => f.rpcLog.filter((x) => x.name === 'automation_enqueue_run').map((x) => x.args.p_key as string).sort();

{ // order triggers
  const f = fake({ automation_workflows: [wfRow(), wfRow({ id: 'wf2', trigger: 'order_placed', trigger_value: null }), wfRow({ id: 'wf3', trigger: 'order_status', trigger_value: 'shipped' }), wfRow({ id: 'wf4', status: 'paused' })], orders: [{ project_id: P, external_id: '41', customer_id: C }] });
  f.rpcOut.automation_enqueue_run = () => 'run-id'; f.rpcOut.automation_claim_runs = () => [];
  const r = await triggerOrder(deps(f), P, order(), 'PKR');
  assert.equal(r.started, 2); assert.deepEqual(keysOf(f), ['order:41:placed', 'order:41:status:completed'], 'a completed order starts the placed and completed workflows, not the shipped or paused ones');
  const first = f.rpcLog.find((x) => x.name === 'automation_enqueue_run')!.args;
  assert.equal(first.p_customer, C); assert.equal((first.p_context as Record<string, string>).customer_name, 'Ayesha Khan'); assert.equal((first.p_context as Record<string, string>).order_id, '41'); assert.ok((first.p_context as Record<string, string>)._since);
  assert.ok(f.rpcLog.some((x) => x.name === 'automation_claim_runs'), 'runs start right away');
  const old = fake({ automation_workflows: [wfRow(), wfRow({ id: 'wf2', trigger: 'order_placed', trigger_value: null })] }); old.rpcOut.automation_enqueue_run = () => 'x';
  assert.equal((await triggerOrder(deps(old), P, order({ date_created_gmt: '2026-10-01T00:00:00', date_modified_gmt: '2026-10-01T00:00:00' }), 'PKR')).started, 0, 'old orders never start anything');
  const before = fake({ automation_workflows: [wfRow({ enabled_at: '2026-12-03T11:59:30Z' })] }); before.rpcOut.automation_enqueue_run = () => 'x';
  assert.equal((await triggerOrder(deps(before), P, order(), 'PKR')).started, 0, 'an order changed before the workflow was switched on is not replayed');
  const ref = fake({ automation_workflows: [wfRow({ trigger_value: 'refunded' })] }); ref.rpcOut.automation_enqueue_run = () => 'x';
  await triggerOrder(deps(ref), P, order({ status: 'processing', refunds: [{ id: 7, total: '-500' }, { id: 8, total: '-100' }] }), 'PKR');
  assert.deepEqual(keysOf(ref), ['order:41:refund:7', 'order:41:refund:8'], 'one run per refund'); assert.equal((ref.rpcLog[0].args.p_context as Record<string, string>).refund_amount.replace(/\s/g, ' '), 'Rs 500.00');
  const dead = fake({ automation_workflows: [wfRow({ trigger: 'order_placed', trigger_value: null })] }); dead.rpcOut.automation_enqueue_run = () => 'x';
  assert.equal((await triggerOrder(deps(dead), P, order({ status: 'cancelled' }), 'PKR')).started, 0, 'a cancelled order is not a new order');
  const dup = fake({ automation_workflows: [wfRow()] }); dup.rpcOut.automation_enqueue_run = () => null;
  assert.equal((await triggerOrder(deps(dup), P, order(), 'PKR')).started, 0, 'a repeated webhook starts nothing (duplicate key)');
  const none = fake(); assert.deepEqual(await triggerOrder(deps(none), P, order(), 'PKR'), { started: 0 });
  const boom = fake({ automation_workflows: [wfRow()] }); boom.rpcOut.automation_enqueue_run = () => { throw new Error('db down'); };
  assert.deepEqual(await triggerOrder(deps(boom), P, order(), 'PKR'), { started: 0 }, 'an error never reaches the order webhook');
}
{ // scans
  const cust = (id: string, at: string): Row => ({ id, project_id: P, name: 'N' + id, email: id + '@m.com', created_at: at, deleted_at: null });
  const f = fake({ automation_workflows: [wfRow({ trigger: 'customer_created', trigger_value: null, enabled_at: '2026-12-02T00:00:00Z' })], customers: [cust('c1', '2026-12-01T10:00:00Z'), cust('c2', '2026-12-02T10:00:00Z'), cust('c3', '2026-12-03T09:00:00Z')] });
  f.rpcOut.automation_enqueue_run = () => 'x'; const r = await scanTriggers(deps(f), Date.now() + 5000);
  assert.equal(r.started, 2); assert.deepEqual(keysOf(f), ['cust:c2', 'cust:c3'], 'customers who existed before switch-on are not welcomed');
  // segment: first scan baselines, later scans start new members only
  const seg = fake({ automation_workflows: [wfRow({ trigger: 'segment_entered', trigger_value: 'vip', baseline_done: false })], customers: [cust('c1', ''), cust('c2', '')], automation_runs: [] });
  seg.rpcOut.automation_enqueue_run = () => 'x';
  const members = async () => [{ id: 'c1', orders: 3 }, { id: 'c2', orders: 4 }];
  const r1 = await scanTriggers(deps(seg, members), Date.now() + 5000);
  assert.deepEqual([r1.started, r1.baselined], [0, 2], 'people already in the segment are recorded, never messaged'); assert.ok(seg.rpcLog.every((x) => x.args.p_status === 'baseline'));
  assert.equal(seg.db.automation_workflows[0].baseline_done, true);
  seg.rpcLog.length = 0; seg.db.automation_runs = [{ workflow_id: WF, trigger_key: 'seg:vip:c1:3' }, { workflow_id: WF, trigger_key: 'seg:vip:c2:4' }];
  const r2 = await scanTriggers(deps(seg, async () => [{ id: 'c1', orders: 3 }, { id: 'c2', orders: 4 }, { id: 'c1', orders: 3 }]), Date.now() + 5000); assert.equal(r2.started, 0, 'nothing new, no work');
  const r3 = await scanTriggers(deps(seg, async () => [{ id: 'c1', orders: 3 }, { id: 'c2', orders: 5 }]), Date.now() + 5000);
  assert.deepEqual([r3.started, seg.rpcLog.filter((x) => x.name === 'automation_enqueue_run').map((x) => x.args.p_key)], [1, ['seg:vip:c2:5']], 'a returning member (more orders) counts as a new entry');
  // abandoned carts
  const cart = fake({ automation_workflows: [wfRow({ trigger: 'cart_abandoned', trigger_value: null, enabled_at: '2026-12-02T00:00:00Z' })], customers: [cust('c1', ''), cust('c2', ''), cust('c3', '')],
    tracking_events: [{ project_id: P, customer_id: 'c1', type: 'checkout_started', occurred_at: '2026-12-03T08:00:00Z' }, { project_id: P, customer_id: 'c2', type: 'checkout_started', occurred_at: '2026-12-03T07:00:00Z' }, { project_id: P, customer_id: 'c3', type: 'checkout_started', occurred_at: '2026-12-03T11:50:00Z' }, { project_id: P, customer_id: 'c1', type: 'checkout_started', occurred_at: '2026-11-01T08:00:00Z' }] });
  cart.rpcOut.automation_enqueue_run = () => 'x'; cart.rpcOut.automation_customer_state = (a) => ({ purchased_since: a.p_customer === 'c2' });
  const rc = await scanTriggers(deps(cart), Date.now() + 5000);
  assert.equal(rc.started, 1); assert.deepEqual(keysOf(cart), ['cart:c1:2026-12-03'], 'c2 bought after leaving, c3 left under 30 minutes ago, the old event is outside the window');
}
{ // executing runs
  const run = (steps: Step[], over: Row = {}) => { const f = fake({ automation_workflows: [wfRow({ steps })], whatsapp_templates: [{ id: W1, category: 'UTILITY' }, { id: W2, category: 'MARKETING' }] });
    const claimed = [{ id: 'run1', project_id: P, workflow_id: WF, customer_id: C, context: { customer_name: 'Ayesha', customer_email: 'a@m.com', order_id: '41', _since: '2026-12-03T10:00:00Z' }, step_index: 0, started_at: '2026-12-03T10:00:00Z', attempts: 0, ...over }];
    let n = 0; f.rpcOut.automation_claim_runs = () => (n++ === 0 ? claimed : []);
    f.rpcOut.email_queue_automation = () => ({ id: 'm', queued: true, skip_reason: null, duplicate: false }); f.rpcOut.wa_queue_automation = () => ({ id: 'w', queued: true, skip_reason: null, duplicate: false });
    f.rpcOut.automation_customer_state = () => ({ found: true, email_subscribed: true, whatsapp_subscribed: true, order_count: 1, purchased_since: false });
    return f; };
  const calls = (f: ReturnType<typeof fake>, n: string) => f.rpcLog.filter((x) => x.name === n);
  // email + whatsapp, then complete
  let f = run([{ type: 'email', template_id: E1, purpose: 'transactional' }, { type: 'whatsapp', template_id: W1, params: ['{{customer_name}}'] }]);
  let r = await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.deepEqual(r, { ran: 1, failed: 0 });
  const em = calls(f, 'email_queue_automation')[0].args; assert.equal(em.p_key, 'a:run1:0'); assert.equal(em.p_kind, 'transactional'); assert.equal(em.p_to, 'a@m.com'); assert.equal(em.p_automation, WF); assert.equal((em.p_vars as Record<string, string>)._since, undefined, 'internal values are not passed on as variables');
  const wa = calls(f, 'wa_queue_automation')[0].args; assert.equal(wa.p_key, 'a:run1:1'); assert.equal(wa.p_kind, 'transactional', 'a utility template follows the order-update rules'); assert.deepEqual((wa.p_vars as Record<string, unknown>)._params, ['{{customer_name}}']);
  assert.equal(calls(f, 'automation_advance').at(-1)!.args.p_status, 'completed');
  f = run([{ type: 'whatsapp', template_id: W2, params: [] }]); await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'wa_queue_automation')[0].args.p_kind, 'promotional', 'a marketing template follows the marketing rules');
  // wait
  f = run([{ type: 'wait', minutes: 180 }, { type: 'email', template_id: E1, purpose: 'promotional' }]); await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 });
  const adv = calls(f, 'automation_advance')[0].args; assert.deepEqual([adv.p_step, adv.p_status, adv.p_next], [1, 'active', new Date(NOW.getTime() + 180 * 60_000).toISOString()]); assert.equal(calls(f, 'email_queue_automation').length, 0, 'nothing is sent before the wait is over');
  f = run([{ type: 'wait', minutes: 180 }, { type: 'email', template_id: E1, purpose: 'promotional' }], { step_index: 1 }); await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'email_queue_automation').length, 1, 'after the wait the run continues at the next step');
  // conditions
  f = run([{ type: 'condition', check: 'no_purchase_since_trigger', on_false: 'stop' }, { type: 'email', template_id: E1, purpose: 'promotional' }]);
  f.rpcOut.automation_customer_state = () => ({ found: true, email_subscribed: true, whatsapp_subscribed: true, order_count: 2, purchased_since: true });
  await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'email_queue_automation').length, 0); assert.deepEqual([calls(f, 'automation_advance')[0].args.p_status, calls(f, 'automation_advance')[0].args.p_reason], ['stopped', 'condition_not_met']);
  assert.equal(calls(f, 'automation_customer_state')[0].args.p_since, '2026-12-03T10:00:00Z', 'the condition looks at purchases since the trigger');
  f = run([{ type: 'condition', check: 'whatsapp_subscribed', on_false: 'skip_next' }, { type: 'whatsapp', template_id: W1, params: ['x'] }, { type: 'email', template_id: E1, purpose: 'promotional' }]);
  f.rpcOut.automation_customer_state = () => ({ found: true, email_subscribed: true, whatsapp_subscribed: false, order_count: 1, purchased_since: false });
  await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'wa_queue_automation').length, 0, 'skip_next skips the WhatsApp step'); assert.equal(calls(f, 'email_queue_automation').length, 1, 'and the run goes on'); assert.equal(calls(f, 'email_queue_automation')[0].args.p_key, 'a:run1:2');
  // a refused message is recorded and the run continues
  f = run([{ type: 'email', template_id: E1, purpose: 'promotional' }, { type: 'whatsapp', template_id: W1, params: ['x'] }]);
  f.rpcOut.email_queue_automation = () => ({ id: 'm', queued: false, skip_reason: 'no_consent', duplicate: false });
  await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'wa_queue_automation').length, 1, 'no email consent: the WhatsApp step still runs');
  assert.ok(calls(f, 'automation_log').some((x) => x.args.p_outcome === 'skipped' && /no_consent/.test(String(x.args.p_detail))), 'the reason is in the history');
  assert.equal(calls(f, 'automation_advance').at(-1)!.args.p_status, 'completed');
  // a deleted template does not break the run
  f = run([{ type: 'email', template_id: E1, purpose: 'promotional' }, { type: 'whatsapp', template_id: W1, params: ['x'] }]); f.rpcOut.email_queue_automation = () => { throw new Error('x'); };
  (f.admin as unknown as { rpc: (n: string, a: Row) => Promise<unknown> }).rpc = (async (name: string, args: Row) => { f.rpcLog.push({ name, args }); if (name === 'email_queue_automation') return { data: null, error: { message: 'Template not found' } }; const o = f.rpcOut[name]; return { data: o ? o(args) : null, error: null }; });
  await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'wa_queue_automation').length, 1); assert.ok(calls(f, 'automation_log').some((x) => /deleted/.test(String(x.args.p_detail))));
  // an error retries the run later
  f = run([{ type: 'email', template_id: E1, purpose: 'promotional' }]); f.rpcOut.email_queue_automation = () => { throw new Error('db blip'); };
  r = await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.deepEqual(r, { ran: 0, failed: 1 }); assert.equal(calls(f, 'automation_fail')[0].args.p_error, 'db blip'); assert.ok(!calls(f, 'automation_advance').length, 'not marked finished');
  // deleted workflow
  f = run([]); f.db.automation_workflows = []; await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 }); assert.equal(calls(f, 'automation_advance')[0].args.p_reason, 'workflow_deleted');
  // a run restarted after a crash re-uses the same message keys (so nothing sends twice)
  f = run([{ type: 'email', template_id: E1, purpose: 'promotional' }, { type: 'whatsapp', template_id: W1, params: ['x'] }]); await processRuns(deps(f), { limit: 10, deadline: Date.now() + 5000 });
  const g = run([{ type: 'email', template_id: E1, purpose: 'promotional' }, { type: 'whatsapp', template_id: W1, params: ['x'] }]); await processRuns(deps(g), { limit: 10, deadline: Date.now() + 5000 });
  assert.deepEqual(f.rpcLog.filter((x) => /queue_automation/.test(x.name)).map((x) => x.args.p_key), g.rpcLog.filter((x) => /queue_automation/.test(x.name)).map((x) => x.args.p_key), 'message keys depend only on the run and step');
}
{ // owner actions
  const SEG = 'custom:abc';
  const base = (): ReturnType<typeof fake> => fake({ email_templates: [{ id: E1, project_id: P, kind: 'promotional', name: 'Welcome' }], whatsapp_templates: [{ id: W1, project_id: P, status: 'APPROVED', supported: true, category: 'UTILITY', param_count: 1 }, { id: W2, project_id: P, status: 'PENDING', supported: true, category: 'MARKETING', param_count: 0 }], customer_segments: [{ id: 'abc', project_id: P }] });
  const f = base(); const d = { admin: f.admin, now: () => NOW };
  const made = await createWorkflow(d, U, { projectId: P, starter: 'welcome' });
  const row = f.db.automation_workflows.find((w) => w.id === made.id)!; assert.equal(row.status, 'draft'); assert.equal((row.steps as Step[])[0].type, 'email'); assert.equal((row.steps as { template_id: string }[])[0].template_id, E1, 'the Welcome template is linked automatically');
  await assert.rejects(createWorkflow(d, U, { projectId: P, starter: 'birthday' }), /birthday/); await assert.rejects(createWorkflow(d, U, { projectId: P, starter: 'nope' }), /Unknown starter/); await assert.rejects(createWorkflow(d, 'someone-else', { projectId: P }), /not found/);
  const blank = await createWorkflow(d, U, { projectId: P }); assert.ok(blank.id);
  await assert.rejects(setWorkflowStatus(d, U, { id: made.id, status: 'active' }), /Connect your email provider/);
  f.db.email_connections = [{ project_id: P, status: 'connected', postal_address: null }]; await assert.rejects(setWorkflowStatus(d, U, { id: made.id, status: 'active' }), /postal address/);
  f.db.email_connections = [{ project_id: P, status: 'connected', postal_address: '1 Mall Road' }];
  const on = await setWorkflowStatus(d, U, { id: made.id, status: 'active' }); assert.equal(on.status, 'active'); assert.equal(row.enabled_at, NOW.toISOString(), 'the switch-on moment is recorded so the past is never replayed'); assert.equal(row.baseline_done, false);
  await setWorkflowStatus(d, U, { id: made.id, status: 'paused' }); row.enabled_at = '2026-11-01T00:00:00Z'; await setWorkflowStatus(d, U, { id: made.id, status: 'active' }); assert.equal(row.enabled_at, '2026-11-01T00:00:00Z', 'resuming keeps the original start time');
  await assert.rejects(setWorkflowStatus(d, U, { id: blank.id, status: 'active' }), /at least one/);
  await assert.rejects(saveWorkflow(d, U, { id: made.id, name: 'W', trigger: 'order_status', trigger_value: 'shipped', steps: row.steps, cap_days: 0 }), /Switch the automation off/);
  await saveWorkflow(d, U, { id: made.id, name: 'Renamed', trigger: 'customer_created', trigger_value: null, steps: row.steps, cap_days: 5 }).catch((e) => assert.match(e.message, /Switch the automation off/));
  assert.deepEqual(await saveWorkflow(d, U, { id: made.id, name: 'Renamed', trigger: row.trigger, trigger_value: row.trigger_value, steps: row.steps, cap_days: 5 }), { saved: true }); assert.equal(row.cap_days, 5);
  await assert.rejects(saveWorkflow(d, U, { id: made.id, name: 'W', trigger: row.trigger, trigger_value: row.trigger_value, steps: [{ type: 'email', template_id: '' }], cap_days: 0 }), /choose an email template/, 'an active automation cannot be saved half-finished');
  await assert.rejects(setWorkflowStatus(d, 'someone-else', { id: made.id, status: 'paused' }), /not found/);
  // whatsapp needs a connection and approval; cart needs tracking; duplicates warn
  const g = base(); const dg = { admin: g.admin, now: () => NOW }; g.db.email_connections = [{ project_id: P, status: 'connected', postal_address: 'x street' }];
  const w = await createWorkflow(dg, U, { projectId: P, starter: 'order_shipped' }); const wrow = g.db.automation_workflows.find((x) => x.id === w.id)!;
  wrow.steps = [{ type: 'whatsapp', template_id: W1, params: ['{{customer_name}}'] }, { type: 'email', template_id: E1, purpose: 'transactional' }];
  await assert.rejects(setWorkflowStatus(dg, U, { id: w.id, status: 'active' }), /Connect WhatsApp/); g.db.whatsapp_connections = [{ project_id: P, status: 'connected' }];
  g.db.email_templates.push({ id: 'e2', project_id: P, kind: 'transactional', event: 'shipping_update', enabled: true }); g.db.whatsapp_rules = [{ project_id: P, event: 'shipping_update', enabled: true }];
  const on2 = await setWorkflowStatus(dg, U, { id: w.id, status: 'active' }); assert.equal(on2.warnings.length, 2, 'it warns that the existing order messages would double up');
  wrow.steps = [{ type: 'whatsapp', template_id: W2, params: [] }]; wrow.status = 'draft'; await assert.rejects(setWorkflowStatus(dg, U, { id: w.id, status: 'active' }), /not approved/);
  const cw = await createWorkflow(dg, U, { projectId: P, starter: 'abandoned_cart' }); const crow = g.db.automation_workflows.find((x) => x.id === cw.id)!; crow.steps = [{ type: 'email', template_id: E1, purpose: 'promotional' }];
  await assert.rejects(setWorkflowStatus(dg, U, { id: cw.id, status: 'active' }), /website tracking/); g.db.tracking_sites = [{ project_id: P, enabled: true }]; await setWorkflowStatus(dg, U, { id: cw.id, status: 'active' });
  void SEG;
  // run actions
  f.rpcOut.automation_retry = () => true; f.db.automation_runs = [{ id: 'aaaaaaaa-0000-0000-0000-0000000000f1', user_id: U }]; assert.deepEqual(await retryRun(d, U, { runId: 'aaaaaaaa-0000-0000-0000-0000000000f1' }), { retried: true });
  f.rpcOut.automation_retry = () => false; await assert.rejects(retryRun(d, U, { runId: 'aaaaaaaa-0000-0000-0000-0000000000f1' }), /Only failed/); await assert.rejects(retryRun(d, 'someone-else', { runId: 'aaaaaaaa-0000-0000-0000-0000000000f1' }), /not found/);
  f.rpcOut.automation_stop = () => true; assert.deepEqual(await stopRun(d, U, { runId: 'aaaaaaaa-0000-0000-0000-0000000000f1' }), { stopped: true });
}
console.log('Automation tests passed');
