// Automation building blocks (pure): triggers, step validation, condition checks, order-status groups, and the starter workflows.
import { unknownVariables } from '../email/render.ts';

export const TRIGGERS = [
  { key: 'customer_created', label: 'A new customer is added', hint: 'Starts for customers added after the automation is switched on.' },
  { key: 'order_placed', label: 'A new order is placed', hint: 'Starts for each new order (last 48 hours only), once per order.' },
  { key: 'order_status', label: 'An order reaches a status', hint: 'Starts when an order moves to the chosen status, once per order.' },
  { key: 'cart_abandoned', label: 'A customer leaves checkout without buying', hint: 'Needs website tracking. Only customers Andaza can identify (they have bought before from the same browser).' },
  { key: 'segment_entered', label: 'A customer enters a segment', hint: 'People already in the segment when you switch it on are not messaged. Only people who join later.' },
] as const;
export type TriggerKey = (typeof TRIGGERS)[number]['key'];
export const STATUS_GROUPS = [
  { key: 'processing', label: 'Processing' }, { key: 'shipped', label: 'Shipped' }, { key: 'delivered', label: 'Delivered' },
  { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }, { key: 'refunded', label: 'Refunded' },
] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number]['key'];
/** Which group a raw WooCommerce status belongs to ("wc-" prefix and custom shipped/delivered statuses included). */
export function orderStatusGroup(raw: string): StatusGroup | null {
  const s = raw.replace(/^wc-/, '').toLowerCase();
  if (s === 'processing') return 'processing'; if (s === 'completed') return 'completed'; if (s === 'cancelled') return 'cancelled'; if (s === 'refunded') return 'refunded';
  if (/ship|dispatch|out-for-delivery/.test(s)) return 'shipped';
  if (/deliver/.test(s) && !/undeliver/.test(s)) return 'delivered';
  return null;
}
/** The Phase 4/5 order notification an automation of this trigger could duplicate. */
export const TX_EVENT_FOR: Record<string, string> = { placed: 'order_received', processing: 'order_processing', completed: 'order_completed', cancelled: 'order_cancelled', refunded: 'refund_issued', shipped: 'shipping_update' };

export type Check = 'no_purchase_since_trigger' | 'order_count_lte' | 'order_count_gte' | 'email_subscribed' | 'whatsapp_subscribed';
export const CHECKS: { key: Check; label: string; needsValue: boolean }[] = [
  { key: 'no_purchase_since_trigger', label: 'The customer has not bought since this started', needsValue: false },
  { key: 'order_count_lte', label: 'The customer has at most this many orders', needsValue: true },
  { key: 'order_count_gte', label: 'The customer has at least this many orders', needsValue: true },
  { key: 'email_subscribed', label: 'The customer agreed to marketing email', needsValue: false },
  { key: 'whatsapp_subscribed', label: 'The customer agreed to WhatsApp marketing', needsValue: false },
];
export type Step =
  | { type: 'wait'; minutes: number }
  | { type: 'condition'; check: Check; value?: number; on_false: 'stop' | 'skip_next' }
  | { type: 'email'; template_id: string; purpose: 'promotional' | 'transactional' }
  | { type: 'whatsapp'; template_id: string; params: string[] };
export interface CustomerState { found: boolean; email_subscribed: boolean; whatsapp_subscribed: boolean; order_count: number; purchased_since: boolean }
export function evalCheck(s: Extract<Step, { type: 'condition' }>, st: CustomerState): boolean {
  switch (s.check) {
    case 'no_purchase_since_trigger': return !st.purchased_since;
    case 'order_count_lte': return st.order_count <= (s.value ?? 0);
    case 'order_count_gte': return st.order_count >= (s.value ?? 0);
    case 'email_subscribed': return st.email_subscribed;
    case 'whatsapp_subscribed': return st.whatsapp_subscribed;
  }
}

export interface ValidationCtx {
  emailTemplates: Map<string, { kind: string }>;
  waTemplates: Map<string, { status: string; supported: boolean; category: string; param_count: number }>;
  segmentKeys: Set<string>;
}
export interface WorkflowInput { name: unknown; trigger: unknown; trigger_value: unknown; steps: unknown; cap_days: unknown }
export interface CleanWorkflow { name: string; trigger: TriggerKey; trigger_value: string | null; steps: Step[]; cap_days: number }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_WAIT = 90 * 24 * 60;
const fail = (m: string): never => { throw new Error(m); };

/** Checks and cleans a workflow definition. Throws an Error with a message fit to show the owner. */
export function validateWorkflow(w: WorkflowInput, ctx: ValidationCtx, opts: { strict?: boolean } = {}): CleanWorkflow {
  const strict = !!opts.strict;   // a draft may still have empty template choices; switching on requires every one
  const name = String(w.name ?? '').trim(); if (!name || name.length > 120) fail('Give the automation a name (up to 120 characters).');
  const trigger = String(w.trigger ?? '') as TriggerKey; if (!TRIGGERS.some((t) => t.key === trigger)) fail('Choose when this automation starts.');
  let tv: string | null = null;
  if (trigger === 'order_status') { tv = String(w.trigger_value ?? ''); if (!STATUS_GROUPS.some((g) => g.key === tv)) fail('Choose which order status starts this automation.'); }
  if (trigger === 'segment_entered') { tv = String(w.trigger_value ?? ''); if (!ctx.segmentKeys.has(tv)) fail('Choose a segment. It may have been deleted.'); }
  const cap = Number(w.cap_days ?? 0); if (!Number.isInteger(cap) || cap < 0 || cap > 365) fail('The frequency cap must be between 0 and 365 days.');
  if (!Array.isArray(w.steps)) fail('The steps are missing.');
  const raw = w.steps as Record<string, unknown>[];
  if (raw.length > 10) fail('An automation can have at most 10 steps.');
  const orderTrigger = trigger === 'order_placed' || trigger === 'order_status';
  const steps: Step[] = raw.map((r, i): Step => {
    const at = `Step ${i + 1}: `, type = String(r?.type ?? '');
    if (type === 'wait') { const m = Number(r.minutes); if (!Number.isInteger(m) || m < 1 || m > MAX_WAIT) fail(at + 'wait between 1 minute and 90 days.'); return { type, minutes: m }; }
    if (type === 'condition') {
      const check = String(r.check ?? '') as Check, def = CHECKS.find((c) => c.key === check); if (!def) fail(at + 'choose a condition.');
      let value: number | undefined; if (def!.needsValue) { value = Number(r.value); if (!Number.isInteger(value) || value < 0 || value > 1000) fail(at + 'enter a whole number of orders.'); }
      const onFalse = String(r.on_false ?? 'stop'); if (onFalse !== 'stop' && onFalse !== 'skip_next') fail(at + 'choose what happens when the condition is not met.');
      return { type, check, ...(value !== undefined ? { value } : {}), on_false: onFalse as 'stop' | 'skip_next' };
    }
    if (type === 'email') {
      const id = String(r.template_id ?? ''), purpose = String(r.purpose ?? 'promotional');
      if (purpose !== 'promotional' && purpose !== 'transactional') fail(at + 'choose the kind of email.');
      if (purpose === 'transactional' && !orderTrigger) fail(at + 'only automations that start from an order can send an order update. Use a marketing email here.');
      if (id && (!UUID.test(id) || !ctx.emailTemplates.has(id))) fail(at + 'that email template no longer exists. Choose another.');
      if (!id && strict) fail(at + 'choose an email template.');
      return { type, template_id: id, purpose: purpose as 'promotional' | 'transactional' };
    }
    if (type === 'whatsapp') {
      const id = String(r.template_id ?? ''), t = ctx.waTemplates.get(id);
      if (id && (!UUID.test(id) || !t)) fail(at + 'that WhatsApp template no longer exists. Sync templates and choose another.');
      if (!id && strict) fail(at + 'choose a WhatsApp template (sync templates first).');
      const params = Array.isArray(r.params) ? r.params.map((p) => String(p ?? '')).slice(0, 20) : [];
      if (params.some((p) => p.length > 200)) fail(at + 'a variable is too long (up to 200 characters).');
      const unk = unknownVariables(...params); if (unk.length) fail(at + `these variables are not recognised: ${unk.map((u) => `{{${u}}}`).join(', ')}.`);
      if (strict && t) {
        if (params.length !== t.param_count) fail(at + `this template has ${t.param_count} variable${t.param_count === 1 ? '' : 's'}; fill in each one.`);
        if (params.some((p) => !p.trim())) fail(at + 'every variable needs a value.');
      }
      return { type, template_id: id, params };
    }
    return fail(at + 'unknown step type.');
  });
  if (steps.length > 0) {
    const last = steps[steps.length - 1]; if (last.type === 'wait' || last.type === 'condition') fail('The last step must send a message. A wait or condition at the end does nothing.');
  }
  steps.forEach((s, i) => { if (s.type === 'condition' && s.on_false === 'skip_next' && i === steps.length - 1) fail(`Step ${i + 1}: there is no next step to skip.`); });
  return { name, trigger, trigger_value: tv, steps, cap_days: cap };
}
/** Extra checks before an automation can be switched on: it needs at least one message, and every template it uses must be usable right now. */
export function readiness(steps: Step[], ctx: ValidationCtx): string[] {
  const problems: string[] = [];
  if (!steps.some((s) => s.type === 'email' || s.type === 'whatsapp')) problems.push('Add at least one email or WhatsApp step.');
  for (const [i, s] of steps.entries()) if (s.type === 'whatsapp') {
    const t = ctx.waTemplates.get(s.template_id);
    if (!t || t.status !== 'APPROVED') problems.push(`Step ${i + 1}: WhatsApp has not approved this template.`);
    else if (!t.supported) problems.push(`Step ${i + 1}: this WhatsApp template type is not supported yet.`);
    else if (t.category === 'AUTHENTICATION') problems.push(`Step ${i + 1}: authentication templates cannot be used here.`);
  }
  return problems;
}

export interface Starter { key: string; name: string; description: string; trigger: TriggerKey; trigger_value: string | null; cap_days: number; steps: Record<string, unknown>[]; emailStarter?: string; available: boolean; unavailable?: string; note?: string }
const DAY = 1440;
const orderNote = 'Order emails and WhatsApp messages for this event are also sent from Email → Templates and WhatsApp → WA templates when those are switched on. Use one or the other, or customers receive both.';
export const STARTERS: Starter[] = [
  { key: 'welcome', name: 'New customer welcome', description: 'Welcome email for new customers who agreed to marketing.', trigger: 'customer_created', trigger_value: null, cap_days: 0, emailStarter: 'Welcome', available: true, steps: [{ type: 'email', purpose: 'promotional' }] },
  { key: 'first_order', name: 'First order journey', description: 'Order confirmation on WhatsApp, then a follow-up email 3 days later. Only for first-time buyers.', trigger: 'order_placed', trigger_value: null, cap_days: 0, available: true, steps: [{ type: 'condition', check: 'order_count_lte', value: 1, on_false: 'stop' }, { type: 'whatsapp' }, { type: 'wait', minutes: 3 * DAY }, { type: 'email', purpose: 'promotional' }], note: orderNote },
  { key: 'order_processing', name: 'Order processing notification', description: 'Tell the customer their order is being prepared.', trigger: 'order_status', trigger_value: 'processing', cap_days: 0, available: true, steps: [{ type: 'whatsapp' }, { type: 'email', purpose: 'transactional' }], note: orderNote },
  { key: 'order_shipped', name: 'Order shipped notification', description: 'Tell the customer their order is on its way.', trigger: 'order_status', trigger_value: 'shipped', cap_days: 0, available: true, steps: [{ type: 'whatsapp' }, { type: 'email', purpose: 'transactional' }], note: orderNote },
  { key: 'order_delivered', name: 'Order delivered notification', description: 'Confirm delivery. Needs a store status containing "delivered" (the standard WooCommerce statuses do not have one).', trigger: 'order_status', trigger_value: 'delivered', cap_days: 0, available: true, steps: [{ type: 'whatsapp' }, { type: 'email', purpose: 'transactional' }] },
  { key: 'abandoned_cart', name: 'Abandoned cart recovery', description: 'Reminder 2 hours after checkout is left, a second one the next day, only while the customer has not bought.', trigger: 'cart_abandoned', trigger_value: null, cap_days: 7, emailStarter: 'Abandoned cart', available: true,
    steps: [{ type: 'wait', minutes: 120 }, { type: 'condition', check: 'no_purchase_since_trigger', on_false: 'stop' }, { type: 'email', purpose: 'promotional' }, { type: 'wait', minutes: DAY }, { type: 'condition', check: 'no_purchase_since_trigger', on_false: 'stop' }, { type: 'whatsapp' }] },
  { key: 'post_purchase', name: 'Post-purchase follow-up', description: 'Thank-you email 3 days after an order is completed.', trigger: 'order_status', trigger_value: 'completed', cap_days: 0, available: true, steps: [{ type: 'wait', minutes: 3 * DAY }, { type: 'email', purpose: 'promotional' }] },
  { key: 'review_request', name: 'Product review request', description: 'Ask for a review 7 days after an order is completed.', trigger: 'order_status', trigger_value: 'completed', cap_days: 30, available: true, steps: [{ type: 'wait', minutes: 7 * DAY }, { type: 'email', purpose: 'promotional' }] },
  { key: 'win_back', name: 'Customer win-back', description: 'Email customers who bought before but have gone quiet, when they enter the Inactive segment.', trigger: 'segment_entered', trigger_value: 'inactive', cap_days: 60, emailStarter: 'Win-back', available: true, steps: [{ type: 'email', purpose: 'promotional' }] },
  { key: 'vip', name: 'VIP customer campaign', description: 'Thank customers when they become VIPs.', trigger: 'segment_entered', trigger_value: 'vip', cap_days: 0, emailStarter: 'VIP thank-you', available: true, steps: [{ type: 'email', purpose: 'promotional' }] },
  { key: 'birthday', name: 'Birthday campaign', description: 'A birthday offer.', trigger: 'customer_created', trigger_value: null, cap_days: 0, available: false, unavailable: 'Andaza does not store customers\' birthdays yet, so this cannot run.', steps: [] },
  { key: 'refund', name: 'Refund notification', description: 'Tell the customer their refund has been issued.', trigger: 'order_status', trigger_value: 'refunded', cap_days: 0, available: true, steps: [{ type: 'whatsapp' }, { type: 'email', purpose: 'transactional' }], note: orderNote },
];
