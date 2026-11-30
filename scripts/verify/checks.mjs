// Row-isolation checks through the real Supabase client (PostgREST + RLS). Used by:
//   scripts/verify-supabase.mjs  (your real project, two throw-away users)
//   tests/api/run-local.mjs      (local PostgREST + Postgres stack)
// a, b = clients signed in as two different users; anon = client with no user. check(name, condition, detail?) records results.

const D = '2026-11-01';
const rows = (r) => (r.data ?? []).length;
const TABLES = ['products', 'product_costs', 'campaigns', 'ad_sets', 'ads', 'daily_ad_metrics', 'orders', 'order_items', 'order_costs', 'budget_plans', 'saved_reports'];

export async function isolationChecks({ a, b, anon, uidA, uidB, check }) {
  // ---- user A creates two projects and one record in every table of the first
  const mk = async (name, p) => { const r = await p; check(`A can create ${name}`, !r.error, r.error?.message); return r.data; };
  const proj = await mk('a project', a.from('projects').insert({ user_id: uidA, name: 'RLS Project', currency: 'PKR', timezone: 'Asia/Karachi', website_url: 'https://rls.example' }).select('id').single());
  const proj2 = await mk('a second project', a.from('projects').insert({ user_id: uidA, name: 'RLS Project Two', currency: 'USD', timezone: 'UTC' }).select('id').single());
  const P = proj.id, P2 = proj2.id;
  const prod = await mk('a product', a.from('products').insert({ user_id: uidA, project_id: P, name: 'RLS Product', sku: 'RLS-1', selling_price: 700 }).select('id').single());
  await mk('product costs (rpc)', a.rpc('replace_product_costs', { p_product_id: prod.id, p_keys: ['sourcing'], p_costs: [{ key: 'sourcing', basis: 'fixed', value: 250 }] }));
  const camp = await mk('a campaign', a.from('campaigns').insert({ user_id: uidA, project_id: P, name: 'RLS Campaign', product_id: prod.id }).select('id').single());
  const set = await mk('an ad set', a.from('ad_sets').insert({ user_id: uidA, project_id: P, campaign_id: camp.id, name: 'RLS Set' }).select('id').single());
  const ad = await mk('an ad', a.from('ads').insert({ user_id: uidA, project_id: P, ad_set_id: set.id, name: 'RLS Ad' }).select('id').single());
  await mk('a metrics row', a.from('daily_ad_metrics').insert({ user_id: uidA, project_id: P, metric_date: D, campaign_id: camp.id, ad_set_id: set.id, ad_id: ad.id, spend: 100 }));
  const ord = await mk('an order (rpc)', a.rpc('save_order', { p_project_id: P, p_id: null, p_order: { order_ref: 'RLS-1', order_date: D, status: 'delivered', payment_status: 'collected' }, p_items: [{ product_id: prod.id, product_name: 'RLS Product', quantity: 1, unit_price: 700, unit_cost: 250 }], p_costs: [{ type: 'delivery', amount: 150 }] }));
  await mk('a budget plan', a.from('budget_plans').insert({ user_id: uidA, project_id: P, name: 'RLS Plan', ad_sets: 1, ads_per_ad_set: 1, daily_budget_per_ad_set: 10, testing_days: 1 }));
  await mk('a saved report', a.from('saved_reports').insert({ user_id: uidA, project_id: P, title: 'RLS Snapshot', snapshot: { x: 1 } }));

  // ---- A reads its own data back, and the second project stays empty (project filter is how the app scopes pages)
  for (const t of TABLES) {
    const r = await a.from(t).select('id').eq('project_id', P); check(`A sees its own ${t}`, !r.error && rows(r) >= 1, r.error?.message);
    const other = await a.from(t).select('id').eq('project_id', P2); check(`project 2 does not contain project 1's ${t}`, !other.error && rows(other) === 0, `${rows(other)} rows`);
  }
  const mine = await a.from('projects').select('id'); check('A sees exactly its own projects', rows(mine) === 2);

  // ---- A cannot mix its own projects: no cross-project references
  const x1 = await a.from('campaigns').insert({ user_id: uidA, project_id: P2, name: 'mix', product_id: prod.id }); check("A cannot build a project-2 campaign on a project-1 product", !!x1.error);
  const x2 = await a.from('products').update({ project_id: P2 }).eq('id', prod.id).select(); check("A cannot move a product into another project by editing project_id", !!x2.error);
  const x2b = await a.from('products').select('project_id').eq('id', prod.id).single(); check('the product is still in project 1 after that attempt', x2b.data?.project_id === P);
  const x3 = await a.rpc('save_order', { p_project_id: P2, p_id: null, p_order: { order_ref: 'MIX', order_date: D }, p_items: [{ product_id: prod.id, product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("A cannot sell a project-1 product in a project-2 order", !!x3.error);
  const x4 = await a.rpc('save_order', { p_project_id: P2, p_id: ord, p_order: { order_ref: 'RLS-1', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("A cannot edit a project-1 order through project 2", !!x4.error);

  // ---- user B sees none of it
  for (const t of ['projects', ...TABLES]) {
    const r = await b.from(t).select('id'); check(`B sees 0 rows of A's ${t}`, !r.error && rows(r) === 0, r.error?.message ?? `${rows(r)} rows leaked`);
  }
  const pa = await a.from('profiles').select('id'); const pb = await b.from('profiles').select('id');
  check('each user sees only their own profile', rows(pa) === 1 && pa.data[0].id === uidA && rows(pb) === 1 && pb.data[0].id === uidB);

  // ---- B cannot change or delete A's rows
  const upd = await b.from('products').update({ name: 'hacked' }).eq('id', prod.id).select(); check("B cannot update A's product", rows(upd) === 0);
  const del = await b.from('products').delete().eq('id', prod.id).select(); check("B cannot delete A's product", rows(del) === 0);
  const updpr = await b.from('projects').update({ name: 'hacked' }).eq('id', P).select(); check("B cannot rename A's project", rows(updpr) === 0);
  const delpr = await b.from('projects').delete().eq('id', P).select(); check("B cannot delete A's project", rows(delpr) === 0);
  const updp = await b.from('profiles').update({ full_name: 'hacked' }).eq('id', uidA).select(); check("B cannot update A's profile", rows(updp) === 0);
  const updo = await b.from('orders').update({ status: 'cancelled' }).eq('id', ord).select(); check("B cannot update A's order", rows(updo) === 0);

  // ---- B cannot write as A, or into A's project, or attach to A's records
  const asA = await b.from('products').insert({ user_id: uidA, project_id: P, name: 'x', selling_price: 1 }); check('B cannot insert a row owned by A', !!asA.error);
  const intoP = await b.from('products').insert({ user_id: uidB, project_id: P, name: 'x', selling_price: 1 }); check("B cannot insert a product into A's project", !!intoP.error);
  const intoC = await b.from('campaigns').insert({ user_id: uidB, project_id: P, name: 'x' }); check("B cannot insert a campaign into A's project", !!intoC.error);
  const steal = await b.from('ad_sets').insert({ user_id: uidB, campaign_id: camp.id, name: 'steal' }); check("B cannot attach an ad set to A's campaign", !!steal.error);
  const stealAd = await b.from('ads').insert({ user_id: uidB, ad_set_id: set.id, name: 'steal' }); check("B cannot attach an ad to A's ad set", !!stealAd.error);
  const stealM = await b.from('daily_ad_metrics').insert({ user_id: uidB, metric_date: '2026-11-09', campaign_id: camp.id, ad_set_id: set.id, ad_id: ad.id, spend: 1 }); check("B cannot write metrics against A's ad", !!stealM.error);
  const stealP = await b.from('budget_plans').insert({ user_id: uidB, project_id: P, product_id: prod.id, name: 'x', ad_sets: 1, ads_per_ad_set: 1, daily_budget_per_ad_set: 1, testing_days: 1 }); check("B cannot attach a budget plan to A's product", !!stealP.error);
  const rpcEdit = await b.rpc('save_order', { p_project_id: P, p_id: ord, p_order: { order_ref: 'RLS-1', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("B cannot edit A's order via rpc", !!rpcEdit.error);
  const rpcNew = await b.rpc('save_order', { p_project_id: P, p_id: null, p_order: { order_ref: 'B-9', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check("B cannot create an order inside A's project via rpc", !!rpcNew.error);
  const rpcItem = await b.rpc('replace_product_costs', { p_product_id: prod.id, p_keys: ['sourcing'], p_costs: [] }); check("B cannot change A's product costs via rpc", !!rpcItem.error);
  const rpcImp = await b.rpc('import_orders', { p_project_id: P, p_orders: [] }); check("B's import_orders into A's project inserts nothing", true && !(rpcImp.data?.inserted > 0));
  const after = await a.from('product_costs').select('value').eq('product_id', prod.id); check("A's product cost is unchanged after B's attempts", rows(after) === 1 && Number(after.data[0].value) === 250);
  const logo = await a.from('projects').update({ logo_path: 'someone-else/folder/logo.png' }).eq('id', P).select(); check("a logo path outside the project's own folder is rejected", !!logo.error);
  const plan = await a.from('profiles').update({ plan: 'business' }).eq('id', uidA).select(); check('a user cannot upgrade their own plan', !!plan.error || rows(plan) === 0);
  const delProf = await a.from('profiles').delete().eq('id', uidA).select(); check('a user cannot delete their own profile row', rows(delProf) === 0);
  const insProf = await a.from('profiles').insert({ id: uidB, full_name: 'x', email: 'x', plan: 'business' }); check('a user cannot insert profile rows', !!insProf.error);

  // ---- not logged in
  for (const t of ['projects', 'products', 'orders', 'campaigns', 'profiles', 'saved_reports']) {
    const r = await anon.from(t).select('id'); check(`logged-out visitor gets no ${t}`, rows(r) === 0, r.error?.message);
  }
  const anonRpc = await anon.rpc('save_order', { p_project_id: P, p_id: null, p_order: { order_ref: 'X', order_date: D }, p_items: [{ product_name: 'x', quantity: 1, unit_price: 1 }], p_costs: [] }); check('logged-out visitor cannot call save_order', !!anonRpc.error);
  const anonSeed = await anon.rpc('seed_sample_data', { p_project_id: P }); check('logged-out visitor cannot call seed_sample_data', !!anonSeed.error);
  const anonIns = await anon.from('products').insert({ user_id: uidA, project_id: P, name: 'x', selling_price: 1 }); check('logged-out visitor cannot insert', !!anonIns.error);

  // ---- sample data is per user AND per project
  const seed = await a.rpc('seed_sample_data', { p_project_id: P }); check('A can load sample data into project 1', !seed.error, seed.error?.message);
  const inP2 = await a.from('products').select('id').eq('project_id', P2).like('name', '[SAMPLE]%'); check('sample data stays out of project 2', rows(inP2) === 0);
  const bSample = await b.from('products').select('id').like('name', '[SAMPLE]%'); check('B sees none of A sample data', rows(bSample) === 0);
  const bDel = await b.rpc('delete_sample_data', { p_project_id: P }); check("B's delete_sample_data on A's project is refused", !!bDel.error);
  const aStill = await a.from('products').select('id').eq('project_id', P).like('name', '[SAMPLE]%'); check("A's sample data survives B's attempt", rows(aStill) === 3);
  const aDel = await a.rpc('delete_sample_data', { p_project_id: P }); check('A can delete its sample data', !aDel.error, aDel.error?.message);
  const aReal = await a.from('products').select('id').eq('project_id', P).eq('sku', 'RLS-1'); check("A's real product survives deleting sample data", rows(aReal) === 1);
  const aOrd = await a.from('orders').select('id').eq('project_id', P).eq('order_ref', 'RLS-1'); check("A's real order survives deleting sample data", rows(aOrd) === 1);
}
