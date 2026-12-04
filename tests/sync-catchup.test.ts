// A sync finds orders the webhook never delivered and runs the order pipeline for the recent ones, once.
import assert from 'node:assert/strict';
import { runSync, type IntegrationRow } from '../src/lib/integrations/sync-engine.ts';

const NOW = new Date('2026-12-04T16:00:00.000Z'), P = '11111111-1111-1111-1111-111111111111', I = '22222222-2222-2222-2222-222222222222';
const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString().replace(/\.\d+Z$/, '');
const order = (id: number, hoursAgo: number) => ({ id, number: String(id), status: 'processing', currency: 'PKR', date_created_gmt: iso(hoursAgo), payment_method: 'cod', total: '3000', line_items: [{ id: id * 10, product_id: 5, name: 'Ring', quantity: 1, subtotal: '3000' }], billing: { first_name: 'A', phone: '03001234567', email: 'a@x.pk' } });

function run(opts: { lastSync: string | null; existing: string[]; orders: Record<string, unknown>[]; hook?: boolean; hookThrows?: boolean }) {
  const calls: { projectId: string; ids: unknown[] }[] = [];
  const integ = { id: I, user_id: 'u', project_id: P, provider: 'woocommerce', display_name: 'S', external_account_id: 's.pk', status: 'connected', config: {}, sync_state: null, last_sync_at: opts.lastSync } as IntegrationRow;
  const q = (table: string) => {
    let rows: unknown[] = []; let one = false;
    const b: Record<string, unknown> = {
      select: () => { rows = table === 'integrations' ? [integ] : table === 'projects' ? [{ currency: 'PKR', timezone: 'Asia/Karachi' }] : table === 'orders' ? opts.existing.map((e) => ({ external_id: e })) : []; return b; },
      eq: () => b, in: () => b, order: () => b, limit: () => b, insert: () => { rows = [{ id: 'run1' }]; return b; }, update: () => b,
      maybeSingle: () => { one = true; return b; }, single: () => { one = true; return b; },
      then: (res: (v: unknown) => void) => res({ data: one ? (rows[0] ?? null) : rows, error: null }),
    };
    return b;
  };
  const admin = {
    from: q,
    rpc: async (name: string, a: { p_orders?: unknown[] }) => ({ error: null, data: name === 'try_lock_integration' ? true : name === 'sync_upsert_orders' ? { inserted: a.p_orders?.length ?? 0, updated: 0, failed: [] } : name === 'crm_link_orders' ? { linked: 1, created: 0, ambiguous: 0, skipped: 0 } : null }),
  };
  const woo = { getCurrency: async () => 'PKR', listProducts: async () => ({ data: [], totalPages: 1 }), listVariations: async () => ({ data: [], totalPages: 1 }), listOrders: async () => ({ data: opts.orders, totalPages: 1 }) };
  const deps = { admin: admin as never, getWoo: async () => woo as never, now: () => NOW, ...(opts.hook === false ? {} : { onMissedOrders: async (projectId: string, orders: Record<string, unknown>[]) => { calls.push({ projectId, ids: orders.map((o) => o.id) }); if (opts.hookThrows) throw new Error('boom'); } }) };
  return runSync(deps, I, { mode: 'incremental', trigger: 'cron', budgetMs: 30_000 }).then((r) => ({ r, calls }));
}

const origErr = console.error; console.error = () => {};
{
  const { r, calls } = await run({ lastSync: '2026-12-04T10:00:00Z', existing: ['101'], orders: [order(101, 1), order(102, 2), order(103, 80)] });
  assert.equal(r.status, 'success');
  assert.deepEqual(calls, [{ projectId: P, ids: [102] }], 'only the order the webhook missed, and only if it is recent');
  assert.equal(r.stats.orders.catchup, 1);
}
{ const { calls } = await run({ lastSync: null, existing: [], orders: [order(201, 1)] }); assert.equal(calls.length, 0, 'the very first sync after connecting never messages anyone'); }
{ const { r, calls } = await run({ lastSync: '2026-12-04T10:00:00Z', existing: [], orders: [order(301, 1)], hook: false }); assert.equal(r.status, 'success'); assert.equal(calls.length, 0, 'no hook, nothing happens'); }
{ const { r, calls } = await run({ lastSync: '2026-12-04T10:00:00Z', existing: [], orders: [order(401, 1)], hookThrows: true }); assert.equal(r.status, 'success', 'a failing hook never fails the sync'); assert.equal(calls.length, 1); }
{ const many = Array.from({ length: 15 }, (_, i) => order(500 + i, 1)); const { calls } = await run({ lastSync: '2026-12-04T10:00:00Z', existing: [], orders: many }); assert.equal(calls.flatMap((c) => c.ids).length, 10, 'at most 10 per run'); }
console.error = origErr;
console.log('sync catch-up tests passed');
