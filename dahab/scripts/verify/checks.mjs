// Row-isolation checks through the real Supabase client (PostgREST + RLS). Used by:
//   scripts/verify-supabase.mjs  (your real project, two throw-away users)
//   tests/api/run-local.mjs      (local PostgREST + Postgres stack)
// a, b = clients signed in as two different users; anon = client with no user. check(name, condition, detail?) records results.

const D = '2026-11-01';
const rows = (r) => (r.data ?? []).length;

export async function isolationChecks({ a, b, anon, uidA, uidB, check }) {
  // ---- user A creates one record in every table
  const mk = async (name, p) => { const r = await p; check(`A can create ${name}`, !r.error, r.error?.message); return r.data; };
  const prod = await mk('a product', a.from('products').insert({ user_id: uidA, name: 'RLS Product', sku: 'RLS-1', selling_price: 700 }).select('id').single());
  await mk('product costs (rpc)', a.rpc('replace_product_costs', { p_product_id: prod.id, p_keys: ['sourcing'], p_costs: [{ key: 'sourcing', basis: 'fixed', value: 250 }] }));
  const camp = await mk('a campaign', a.from('campaigns').insert({ user_id: uidA, name: 'RLS Campaign', product_id: prod.id }).select('id').single());
  const set = await mk('an ad set', a.from('ad_sets').insert({ user_id: uidA, campaign_id: camp.id, name: 'RLS Set' }).select('id').single());
  const ad = await mk('an ad', a.from('ads').insert({ user_id: uidA, ad_set_id: set.id, name: 'RLS Ad' }).select('id').single());
  await mk('a metrics row', a.from('daily_ad_metrics').insert({ user_id: uidA, metric_date: D, campaign_id: camp.id, ad_set_id: set.id, ad_id: ad.id, spend: 100 }));
  const ord = await mk('an order (rpc)', a.rpc('save_order', { p_id: null, p_order: { order_ref: 'RLS-1', order_date: D, status: 'delivered', payment_status: 'collected' }, p_items: [{ product_id: prod.id, product_name: 'RLS Product', quantity: 1, unit_price: 700, unit_cost: 250 }], p_costs: [{ type: 'delivery', amount: 150 }] }));
  await mk('a budget plan', a.from('budget_plans').insert({ user_id: uidA, name: 'RLS Plan', ad_sets: 1, ads_per_ad_set: 1, daily_budget_per_ad_set: 10, testing_days: 1 }));
  await mk('a saved report', a.from('saved_reports').insert({ user_id: uidA, title: 'RLS Snapshot', snapshot: { x: 1 } }));

  // ---- A can read its own data back
  for (const t of ['products', 'product_costs', 'campaigns', 'ad_sets', 'ads', 'daily_ad_metrics', 'orders', 'order_items', 'order_costs', 'budget_plans', 'saved_reports']) {
    const r = await a.from(t).select('id'); check(`A sees its own ${t}`, !r.error && rows(r) >= 1, r.error?.message);
  }

  // ---- user B sees none of it
  for (const t of ['products', 'product_costs', 'campaigns', 'ad_sets', 'ads', 'daily_ad_metrics', 'orders', 'order_items', 'order_costs', 'budget_plans', 'saved_reports']) {
    const r = await b.from(t).select('id'); check(`B sees 0 rows of A's ${t}`, !r.error && rows(r) === 0, r.error?.message ?? `${rows(r)} rows leaked`);
  }
  const pa = await a.from('profiles').select('id'); const pb = await b.from('profiles').select('id');
  check('each user sees only their own profile', rows(pa) === 1 && pa.data[0].id === uidA && rows(pb) === 1 && pb.data[0].id === uidB);

  // ---- B cannot change or delete A's rows
  const upd = await b.from('products').update({ name: 'hacked' }).eq('id', prod.id).select(); check("B cannot update A's product", rows(upd) === 0);
  const del = await b.from('products').delete().eq('id', prod.id).select(); check("B cannot delete A's product", rows(del) === 0);
  const updp = await b.from('profiles').update({ full_name: 'hacked' }).eq('id', uidA).select(); check("B cannot update A's profile", rows(updp) === 0);
  const updo = await b.from('orders').update({ status: 'cancelled' }).eq('id', ord).select(); check("B cannot update A's order", rows(updo) === 0);

  // ---- B cannot write as A or attach to A's records
  const asA = await b.from('products').insert({ user_id: uidA, name: 'x', selling_price: 1 }); check('B cannot insert a row owned by A', !!asA.error);
  const steal = await b.from('ad_sets').insert({ user_id: uidB, campaign_id: camp.id, name: 'steal' }); check("B cannot attach an ad set to A's campaign", !!steal.error);
  const stealAd = await b.from('ads').insert({ user_id: uidB, ad_set_id: set.id, name: 'steal' }); check("B cannot attach an ad to A's ad set", !!stealAd.error);
  const stealM = await b.from('daily_ad_metrics').insert({ user_id: uidB, metric_date: '2026-11-09', campaign_id: camp.id, ad_set_id: set.id, ad_id: ad.id, spend: 1 }); check("B cannot write metrics against A's ad", !!stealM.error);
  const stealP = await b.from('budget_plans').insert({ user_id: uidB, product_id: prod.id, name: 'x', ad_sets: 1, ads_per_ad_set: 1, daily_budget_per_ad_set: 1, testing_days: 1 }); check("B cannot attach a budget plan to A's product", !!stealP.error);
  const rpcEdit = await b.rpc('save_order', { p_id: ord, p_order: { order_ref: 'RLS-1', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("B cannot edit A's order via rpc", !!rpcEdit.error);
  const rpcItem = await b.rpc('save_order', { p_id: null, p_order: { order_ref: 'B-1', order_date: D }, p_items: [{ product_id: prod.id, product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("B cannot sell A's product via rpc", !!rpcItem.error);
  const rpcCost = await b.rpc('replace_product_costs', { p_product_id: prod.id, p_keys: ['sourcing'], p_costs: [] }); check("B cannot change A's product costs via rpc", !!rpcCost.error);
  const after = await a.from('product_costs').select('value').eq('product_id', prod.id); check("A's product cost is unchanged after B's attempts", rows(after) === 1 && Number(after.data[0].value) === 250);

  // ---- not logged in
  for (const t of ['products', 'orders', 'campaigns', 'profiles', 'saved_reports']) {
    const r = await anon.from(t).select('id'); check(`logged-out visitor gets no ${t}`, rows(r) === 0, r.error?.message);
  }
  const anonRpc = await anon.rpc('save_order', { p_id: null, p_order: { order_ref: 'X', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check('logged-out visitor cannot call save_order', !!anonRpc.error);
  const anonSeed = await anon.rpc('seed_sample_data'); check('logged-out visitor cannot call seed_sample_data', !!anonSeed.error);
  const anonIns = await anon.from('products').insert({ user_id: uidA, name: 'x', selling_price: 1 }); check('logged-out visitor cannot insert', !!anonIns.error);

  // ---- sample data is per user
  const seed = await a.rpc('seed_sample_data'); check('A can load sample data', !seed.error, seed.error?.message);
  const bSample = await b.from('products').select('id').like('name', '[SAMPLE]%'); check('B sees none of A sample data', rows(bSample) === 0);
  const bDel = await b.rpc('delete_sample_data'); check("B's delete_sample_data removes nothing of A's", !bDel.error);
  const aStill = await a.from('products').select('id').like('name', '[SAMPLE]%'); check("A's sample data survives B's delete", rows(aStill) === 3);
  const aDel = await a.rpc('delete_sample_data'); check('A can delete its sample data', !aDel.error, aDel.error?.message);
  const aReal = await a.from('products').select('id').eq('sku', 'RLS-1'); check("A's real product survives deleting sample data", rows(aReal) === 1);
  const aOrd = await a.from('orders').select('id').eq('order_ref', 'RLS-1'); check("A's real order survives deleting sample data", rows(aOrd) === 1);
}
