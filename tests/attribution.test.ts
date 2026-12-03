// Campaign attribution: link tagging, one source per order, click beats exposure, windows, forged tags, no double counting, reports and dashboard totals.
import assert from 'node:assert/strict';
import { campaignValue, hostSet, parseCampaignValue, tagHtml, tagText, tagUrl, type Tag } from '../src/lib/attribution/utm.ts';
import { attributeProject, decide } from '../src/lib/attribution/engine.ts';
import { buildReport, type MsgStat, type Source, type Touch } from '../src/lib/attribution/report.ts';
import { messageRevenue } from '../src/lib/attribution/dashboard.ts';
import type { Order } from '../src/lib/orders.ts';

const U = 'aaaaaaaa-0000-0000-0000-00000000000a', P = '11111111-0000-0000-0000-00000000000a', C1 = 'c1000000-0000-0000-0000-000000000001', C2 = 'c1000000-0000-0000-0000-000000000002';
const E1 = 'e1000000-0000-0000-0000-000000000001', E2 = 'e1000000-0000-0000-0000-000000000002', W1 = 'f1000000-0000-0000-0000-0000000000a1', A1 = 'a1000000-0000-0000-0000-000000000001', FOREIGN = 'e9999999-0000-0000-0000-000000000009';
const hosts = hostSet(['https://www.shop.example/', 'shop.example:443']);
const tag: Tag = { kind: 'email_campaign', id: E1, medium: 'email' };

// ---- link tagging
{
  assert.deepEqual([...hosts], ['shop.example']);
  const u = new URL(tagUrl('https://www.shop.example/product/ring?color=gold', tag, hosts));
  assert.equal(u.searchParams.get('utm_source'), 'andaza'); assert.equal(u.searchParams.get('utm_medium'), 'email'); assert.equal(u.searchParams.get('utm_campaign'), 'e_' + E1); assert.equal(u.searchParams.get('color'), 'gold', 'existing parameters are kept');
  assert.equal(tagUrl('https://other.example/x', tag, hosts), 'https://other.example/x', 'other websites are never tagged');
  assert.equal(tagUrl('https://shop.example/x?utm_source=insta', tag, hosts), 'https://shop.example/x?utm_source=insta', 'your own UTM tags are left alone');
  assert.equal(tagUrl('https://shop.example/unsubscribe/abc', tag, hosts), 'https://shop.example/unsubscribe/abc'); assert.equal(tagUrl('mailto:a@b.c', tag, hosts), 'mailto:a@b.c'); assert.equal(tagUrl('not a url', tag, hosts), 'not a url');
  const h = tagHtml('<a href="https://shop.example/cart?a=1&amp;b=2">Go</a> <a href="https://x.example/">no</a>', tag, hosts);
  assert.match(h, /href="https:\/\/shop\.example\/cart\?a=1&amp;b=2&amp;utm_source=andaza&amp;utm_medium=email&amp;utm_campaign=e_/); assert.match(h, /href="https:\/\/x\.example\/"/);
  const x = tagText('Shop: https://shop.example/cart. Thanks! https://x.example/y', { kind: 'automation', id: A1, medium: 'whatsapp' }, hosts);
  assert.match(x, /cart\?utm_source=andaza&utm_medium=whatsapp&utm_campaign=a_[0-9a-f-]{36}\. Thanks/, 'the full stop after a link is not part of it'); assert.match(x, /https:\/\/x\.example\/y$/);
  assert.deepEqual(parseCampaignValue(campaignValue({ kind: 'whatsapp_campaign', id: W1 })), { kind: 'whatsapp_campaign', id: W1 });
  for (const bad of ['', null, undefined, 'summer_sale', 'x_' + E1, 'e_notauuid', 'e_' + E1 + 'x', 'E_' + E1.replace('e', 'g')]) assert.equal(parseCampaignValue(bad as string), null, String(bad));
}
// ---- decision rules
{
  const H = 3_600_000, D = 24 * H, T = Date.UTC(2026, 11, 3, 12);
  const clk = (agoH: number, id = E1, channel: 'email' | 'whatsapp' = 'email') => ({ kind: 'email_campaign' as const, id, channel, at: T - agoH * H });
  const exp = (agoH: number, id = E2) => ({ kind: 'email_campaign' as const, id, channel: 'email' as const, at: T - agoH * H });
  assert.equal(decide(T, [], []), null, 'nothing is guessed');
  assert.equal(decide(T, [clk(2)], [])!.level, 'attributed');
  assert.equal(decide(T, [clk(7 * 24 + 1)], []), null, 'a click older than 7 days is too old'); assert.ok(decide(T, [clk(7 * 24 - 1)], []));
  assert.equal(decide(T, [clk(-1)], []), null, 'a click after the order cannot have caused it');
  assert.equal(decide(T, [clk(30, E1), clk(5, 'e2000000-0000-0000-0000-000000000002')], [])!.id, 'e2000000-0000-0000-0000-000000000002', 'the latest click wins');
  assert.equal(decide(T, [clk(48)], [exp(1)])!.level, 'attributed', 'a click beats a more recent exposure');
  assert.deepEqual([decide(T, [], [exp(10)])!.level, decide(T, [], [exp(10)])!.id], ['influenced', E2]);
  assert.equal(decide(T, [], [exp(3 * 24 + 1)]), null, 'a message older than 3 days is not counted'); assert.equal(decide(T, [], [exp(-1)]), null, 'a message after the order is not counted');
  assert.match(decide(T, [clk(2)], [])!.evidence, /120 min/); assert.ok(D > 0);
}

// ---- the engine against a fake database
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


const NOW = Date.UTC(2026, 11, 3, 12);
const iso = (agoMin: number) => new Date(NOW - agoMin * 60_000).toISOString();
const order = (id: string, cust: string, agoMin = 60, over: Row = {}): Row => ({ id, project_id: P, source: 'woocommerce', customer_id: cust, order_date: iso(agoMin).slice(0, 10), created_at: iso(agoMin), external_id: 'w' + id.slice(-3), ...over });
const ev = (cust: string | null, visitor: string | null, campaign: string, agoMin: number, medium = 'email'): Row => ({ project_id: P, customer_id: cust, visitor_id: visitor, utm_source: 'andaza', utm_medium: medium, utm_campaign: campaign, occurred_at: iso(agoMin), type: 'page_view' });
const base = (extra: Record<string, Row[]> = {}) => fake({ email_campaigns: [{ id: E1, project_id: P }, { id: E2, project_id: P }], whatsapp_campaigns: [{ id: W1, project_id: P }], automation_workflows: [{ id: A1, project_id: P }], ...extra });
const O1 = 'd0000000-0000-0000-0000-000000000001', O2 = 'd0000000-0000-0000-0000-000000000002', O3 = 'd0000000-0000-0000-0000-000000000003';
const recorded = (f: ReturnType<typeof fake>) => f.rpcLog.filter((x) => x.name === 'attribution_record');
{
  // a click recognised by customer id, another by visitor link; the forged and foreign tags are ignored
  const f = base({ orders: [order(O1, C1), order(O2, C2), order(O3, C1, 30, { external_id: 'w003' })],
    tracking_events: [ev(C1, null, 'e_' + E1, 90), ev(null, 'visitor-2222', 'a_' + A1, 120, 'whatsapp'), ev(C1, null, 'e_' + FOREIGN, 20), ev(C1, null, 'summer_sale', 10)],
    visitor_links: [{ project_id: P, visitor_id: 'visitor-2222', customer_id: C2 }] });
  const r = await attributeProject(f.admin, P, NOW);
  assert.equal(r.checked, 3); const rec = recorded(f);
  const of = (o: string) => rec.find((x) => x.args.p_order === o)?.args;
  assert.deepEqual([of(O1)!.p_level, of(O1)!.p_email_campaign, of(O1)!.p_channel], ['attributed', E1, 'email']);
  assert.deepEqual([of(O2)!.p_level, of(O2)!.p_automation, of(O2)!.p_channel], ['attributed', A1, 'whatsapp'], 'a visitor link ties the click to the customer, the medium says which channel');
  assert.equal(of(O3)!.p_email_campaign, E1, 'the forged campaign id and the foreign tag are ignored; the real click counts');
  assert.equal(rec.length, 3, 'one record per order');
}
{
  // exposure only counts for promotional, delivered messages in the window; clicks win
  const f = base({ orders: [order(O1, C1, 60), order(O2, C2, 60)],
    message_logs: [{ project_id: P, customer_id: C1, kind: 'promotional', status: 'delivered', campaign_id: E2, automation_id: null, sent_at: iso(600) }, { project_id: P, customer_id: C2, kind: 'transactional', status: 'delivered', campaign_id: null, automation_id: A1, sent_at: iso(600) }],
    whatsapp_messages: [{ project_id: P, customer_id: C1, direction: 'out', kind: 'promotional', status: 'read', campaign_id: W1, automation_id: null, sent_at: iso(300) }] });
  await attributeProject(f.admin, P, NOW);
  const rec = recorded(f); assert.equal(rec.length, 1, 'order two has only an order-update message: nothing');
  assert.deepEqual([rec[0].args.p_level, rec[0].args.p_wa_campaign, rec[0].args.p_channel], ['influenced', W1, 'whatsapp'], 'the most recent delivered message wins');
}
{
  // history is not attributed: old imports, already attributed orders, orders without a customer
  const f = base({ orders: [order(O1, C1, 60, { order_date: '2026-06-01' }), order(O2, C2), { ...order(O3, C1), customer_id: null }], tracking_events: [ev(C1, null, 'e_' + E1, 90), ev(C2, null, 'e_' + E1, 90)], attribution_touchpoints: [{ order_id: O2, level: 'attributed' }] });
  const r = await attributeProject(f.admin, P, NOW); assert.equal(r.checked, 0); assert.equal(recorded(f).length, 0);
  const g = base({ orders: [order(O2, C2)], tracking_events: [ev(C2, null, 'e_' + E1, 90)], attribution_touchpoints: [{ order_id: O2, level: 'influenced' }] });
  await attributeProject(g.admin, P, NOW); assert.equal(recorded(g).length, 1, 'an influenced order is looked at again, because a click may have arrived later');
  const none = base({ orders: [] }); assert.deepEqual(await attributeProject(none.admin, P, NOW), { checked: 0, recorded: 0 });
}
{
  // the order time comes from the store's own order event when tracking saw it
  const f = base({ orders: [order(O1, C1, 10)], tracking_events: [ev(C1, null, 'e_' + E1, 200), { project_id: P, type: 'order_placed', order_external_id: 'w001', occurred_at: iso(100), customer_id: null, visitor_id: null, utm_source: null }] });
  await attributeProject(f.admin, P, NOW); assert.equal(recorded(f)[0].args.p_order_at, iso(100), 'order time is the store order time');
  const late = base({ orders: [order(O1, C1, 10)], tracking_events: [ev(C1, null, 'e_' + E1, 5)] });
  await attributeProject(late.admin, P, NOW); assert.equal(recorded(late).length, 0, 'a visit after the order does not count');
}

// ---- reports: each order once, revenue net of refunds, profit from the shared engine
{
  const mk = (id: string, over: Partial<Order> = {}): Order => ({ id, order_ref: id, order_date: '2026-12-01', customer_ref: null, customer_id: C1, campaign_id: null, discount: 0, shipping_charged: 0, status: 'delivered', payment_status: 'collected', refund_amount: 0, items: [{ product_id: null, product_name: 'Ring', quantity: 1, unit_price: 1000, unit_cost: 400 }], costs: { delivery: 100 }, ...over });
  const orders = [mk('o1'), mk('o2', { refund_amount: 200, payment_status: 'partially_refunded' }), mk('o3'), mk('o4', { status: 'shipped', payment_status: 'unpaid' }), mk('o5', { status: 'cancelled', payment_status: 'unpaid' }), mk('o6'), mk('o7')];
  const sources: Source[] = [{ kind: 'email_campaign', id: E1, name: 'Eid sale', channel: 'email', segment: 'vip' }, { kind: 'whatsapp_campaign', id: W1, name: 'WA promo', channel: 'whatsapp', segment: 'all' }, { kind: 'automation', id: A1, name: 'Win-back', channel: 'mixed', segment: 'inactive' }];
  const stats: MsgStat[] = [{ channel: 'email', campaign_id: E1, automation_id: null, total: 12, sent: 10, delivered: 8, failed: 1, skipped: 1, opened: 4, clicked: 2 }, { channel: 'whatsapp', campaign_id: W1, automation_id: null, total: 5, sent: 5, delivered: 4, failed: 0, skipped: 0, opened: 2, clicked: 0 },
    { channel: 'email', campaign_id: null, automation_id: A1, total: 2, sent: 2, delivered: 2, failed: 0, skipped: 0, opened: 1, clicked: 1 }, { channel: 'whatsapp', campaign_id: null, automation_id: A1, total: 2, sent: 2, delivered: 2, failed: 0, skipped: 0, opened: 1, clicked: 0 }];
  const t = (order_id: string, level: Touch['level'], kind: Touch['source_kind'], id: string, channel: Touch['channel']): Touch => ({ order_id, level, channel, source_kind: kind, email_campaign_id: kind === 'email_campaign' ? id : null, whatsapp_campaign_id: kind === 'whatsapp_campaign' ? id : null, automation_id: kind === 'automation' ? id : null });
  const touches = [t('o1', 'attributed', 'email_campaign', E1, 'email'), t('o1', 'attributed', 'whatsapp_campaign', W1, 'whatsapp'), t('o2', 'attributed', 'email_campaign', E1, 'email'), t('o3', 'influenced', 'email_campaign', E1, 'email'), t('o4', 'attributed', 'email_campaign', E1, 'email'),
    t('o5', 'attributed', 'email_campaign', E1, 'email'), t('o6', 'attributed', 'automation', A1, 'whatsapp'), t('gone', 'attributed', 'email_campaign', E1, 'email')];
  const opt = { countShipping: true, writeOffReturnedCost: false };
  const r = buildReport(sources, stats, touches, orders, opt);
  const eid = r.rows.find((x) => x.id === E1)!, wa = r.rows.find((x) => x.id === W1)!, au = r.rows.find((x) => x.id === A1)!;
  assert.equal(eid.attributedOrders, 2, 'o1 (counted once, for the first row) and o2'); assert.equal(wa.attributedOrders, 0, 'the duplicate touch for o1 did not count again');
  assert.equal(eid.attributedRevenue, 1000 + 800); assert.equal(eid.attributedProfit, (1000 - 400 - 100) + (800 - 400 - 100), 'profit = revenue - product cost - order costs');
  assert.deepEqual([eid.influencedOrders, eid.influencedRevenue, eid.pendingOrders], [1, 1000, 1], 'influenced stays apart; a shipped order is pending; a cancelled one is nothing');
  assert.equal(au.attributedOrders, 1);
  assert.equal(r.totals.attributedOrders, 3); assert.equal(r.totals.attributedRevenue, 2800); assert.equal(r.totals.influencedOrders, 1);
  assert.deepEqual([r.unattributedOrders, r.allOrders], [1, 5], 'o7 is a sale with no source; the totals never exceed the sales');
  assert.ok(r.totals.attributedOrders + r.totals.influencedOrders + r.unattributedOrders <= r.allOrders, 'no order is counted twice');
  assert.equal(eid.openRate, 0.5); assert.equal(eid.clickRate, 0.25); assert.equal(eid.conversionRate, 2 / 8); assert.equal(wa.clickRate, null, 'WhatsApp has no click data: unknown, not zero'); assert.equal(au.clickRate, 0.5, 'a mixed automation uses email deliveries for clicks');
  assert.equal(r.totals.delivered, 16); assert.equal(r.totals.sent, 19);
  // filters
  assert.deepEqual(buildReport(sources, stats, touches, orders, opt, { channel: 'whatsapp' }).rows.map((x) => x.id).sort(), [A1, W1].sort());
  assert.equal(buildReport(sources, stats, touches, orders, opt, { channel: 'whatsapp' }).rows.find((x) => x.id === A1)!.delivered, 2, 'a channel filter only counts that channel');
  assert.deepEqual(buildReport(sources, stats, touches, orders, opt, { kind: 'automation' }).rows.map((x) => x.id), [A1]);
  assert.deepEqual(buildReport(sources, stats, touches, orders, opt, { segment: 'vip' }).rows.map((x) => x.id), [E1]);
  assert.equal(buildReport(sources, stats, touches, orders, opt, { segment: 'nobody' }).rows.length, 0);
  // dashboard totals agree with the report
  const m = messageRevenue(orders, touches.filter((x) => x.order_id !== 'gone'), { from: '2026-12-01', to: '2026-12-01' }, opt);
  assert.deepEqual([m.email.orders, m.email.revenue, m.whatsapp.orders, m.whatsapp.revenue, m.influenced.orders], [2, 1800, 1, 1000, 1], 'o1 is counted once, for the first touch');
  assert.equal(messageRevenue(orders, touches, { from: '2026-11-01', to: '2026-11-30' }, opt).email.orders, 0, 'the date range applies');
}
console.log('Attribution tests passed');
