// Mirrors how the app really calls the API (same payload shapes, error codes the UI relies on, paging).
const rows = (r) => (r.data ?? []).length;
export async function appPatternChecks({ a, b, uidA, uidB, check }) {
  // projects: the create-project form payload, validation codes, limits, cascade
  const mkProj = await a.from('projects').insert({ user_id: uidA, name: 'Pattern Shop', website_url: 'https://shop.example', business_name: 'Pattern Co', industry: 'Jewelry', description: 'd', currency: 'PKR', timezone: 'Asia/Karachi' }).select('id,currency,timezone,created_at').single();
  check('project insert with the create-project form payload', !mkProj.error && mkProj.data.currency === 'PKR', mkProj.error?.message);
  const P = mkProj.data.id;
  check('project name must be unique per user (code 23505)', (await a.from('projects').insert({ user_id: uidA, name: ' pattern shop', currency: 'PKR', timezone: 'UTC' })).error?.code === '23505');
  check('unknown time zone is rejected', !!(await a.from('projects').insert({ user_id: uidA, name: 'Tz', currency: 'PKR', timezone: 'Nowhere/Land' })).error);
  check('bad website URL is rejected', !!(await a.from('projects').insert({ user_id: uidA, name: 'Url', currency: 'PKR', timezone: 'UTC', website_url: 'javascript:alert(1)' })).error);
  const edit = await a.from('projects').update({ name: 'Pattern Shop 2', industry: 'Fashion', timezone: 'Asia/Dubai' }).eq('id', P).select('name,timezone').single();
  check('project settings update works', edit.data?.timezone === 'Asia/Dubai' && edit.data?.name === 'Pattern Shop 2', edit.error?.message);
  const Q = (await a.from('projects').insert({ user_id: uidA, name: 'Second', currency: 'USD', timezone: 'UTC' }).select('id').single()).data.id;
  const qProd = await a.from('products').insert({ user_id: uidA, project_id: Q, name: 'Q ring', sku: 'R-1', selling_price: 5 }).select('id').single();
  check('the same SKU can exist in two projects of one user', !qProd.error, qProd.error?.message);
  // plan limit (free plan = 5 projects). User A already has 4 projects here (2 from the isolation run, P and Q).
  const limited = [];
  for (let i = 0; i < 3; i++) limited.push(await a.from('projects').insert({ user_id: uidA, name: `Limit ${i}`, currency: 'PKR', timezone: 'UTC' }));
  check('plan limit: the 5th project is allowed and the 6th is refused with code 53400', limited.filter((r) => !r.error).length === 1 && limited.some((r) => r.error?.code === '53400'), JSON.stringify(limited.map((r) => r.error?.code ?? 'ok')));

  // profile created by the signup trigger, readable and editable by its owner
  const me = await a.from('profiles').select('preferred_currency,full_name,created_at').eq('id', uidA).single();
  check('profile row exists with default currency PKR and name from signup', me.data?.preferred_currency === 'PKR' && me.data?.full_name === 'User A', me.error?.message);
  const up = await a.from('profiles').update({ full_name: 'User A2', business_name: 'DAHAB', preferred_currency: 'USD' }).eq('id', uidA);
  check('profile update works', !up.error, up.error?.message);
  const bad = await a.from('profiles').update({ preferred_currency: 'RUPEES' }).eq('id', uidA);
  check('invalid currency code is rejected', !!bad.error);
  await a.from('profiles').update({ preferred_currency: 'PKR' }).eq('id', uidA);

  // numbers come back as numbers (numeric and bigint columns)
  const p = await a.from('products').insert({ user_id: uidA, project_id: P, name: 'Ring', sku: 'R-1', selling_price: 1400.5 }).select('id,selling_price').single();
  check('numeric column returns a JS number', typeof p.data?.selling_price === 'number' && p.data.selling_price === 1400.5, JSON.stringify(p.data));
  const dupSku = await a.from('products').insert({ user_id: uidA, project_id: P, name: 'Ring 2', sku: 'R-1', selling_price: 1 });
  check('duplicate SKU gives code 23505 (UI shows a friendly message)', dupSku.error?.code === '23505', dupSku.error?.code);
  const neg = await a.from('products').insert({ user_id: uidA, project_id: P, name: 'Neg', selling_price: -5 });
  check('negative price is rejected by the database', !!neg.error);
  const noSku = await a.from('products').insert([{ user_id: uidA, project_id: P, name: 'N1', selling_price: 1 }, { user_id: uidA, project_id: P, name: 'N2', selling_price: 1 }]);
  check('several products without a SKU are allowed', !noSku.error, noSku.error?.message);

  // product costs via the exact payload the Unit Economics page sends
  const costs = ['sourcing', 'packaging', 'insert', 'delivery', 'cod_fee', 'gateway_fee', 'refund_provision', 'rto', 'return_shipping', 'rent', 'utilities', 'other'];
  const save = await a.rpc('replace_product_costs', { p_product_id: p.data.id, p_keys: costs, p_costs: [{ key: 'sourcing', basis: 'fixed', value: 400 }, { key: 'gateway_fee', basis: 'pct_order_revenue', value: 2.5 }] });
  check('replace_product_costs accepts the app payload', !save.error, save.error?.message);
  const got = await a.from('product_costs').select('product_id,cost_key,basis,value').eq('product_id', p.data.id).order('cost_key');
  check('cost rows round-trip with numeric values', rows(got) === 2 && got.data.every((c) => typeof c.value === 'number') && got.data.find((c) => c.cost_key === 'gateway_fee').value === 2.5);
  const again = await a.rpc('replace_product_costs', { p_product_id: p.data.id, p_keys: costs, p_costs: [] });
  check('saving an empty cost list clears all costs', !again.error && rows(await a.from('product_costs').select('id').eq('product_id', p.data.id)) === 0);

  // campaign + planner "generate structure" bulk inserts
  const c = await a.from('campaigns').insert({ user_id: uidA, project_id: P, name: 'Camp', product_id: p.data.id, budget_type: 'ABO', status: 'draft', winning_multiplier: 2, min_purchases: 10, min_spend: 0, min_days: 3, start_date: '2026-11-01', end_date: null }).select('id').single();
  check('campaign insert with the form payload', !c.error, c.error?.message);
  const badDates = await a.from('campaigns').insert({ user_id: uidA, project_id: P, name: 'Bad', start_date: '2026-12-01', end_date: '2026-11-01' });
  check('end date before start date is rejected', !!badDates.error);
  const sets = await a.from('ad_sets').insert(Array.from({ length: 5 }, (_, i) => ({ user_id: uidA, project_id: P, campaign_id: c.data.id, name: `Ad Set ${i + 1}`, daily_budget: 200, start_date: null, status: 'draft' }))).select('id,name');
  check('bulk insert of 5 ad sets returns ids', !sets.error && rows(sets) === 5, sets.error?.message);
  const adIns = await a.from('ads').insert(sets.data.flatMap((s, i) => Array.from({ length: 3 }, (_, j) => ({ user_id: uidA, project_id: P, ad_set_id: s.id, name: `Ad ${i + 1}.${j + 1}`, destination_url: 'https://example.com/lp', status: 'draft' }))));
  check('bulk insert of 15 ads', !adIns.error, adIns.error?.message);
  const setIds = sets.data.map((x) => x.id);
  const allAds = await a.from('ads').select('id,ad_set_id,name,creative_type,destination_url').in('ad_set_id', setIds).order('created_at').order('id').range(0, 999);
  check('ads list loads for the campaign', rows(allAds) === 15, `${rows(allAds)} ads`);

  // ad performance rows: duplicate guard + hierarchy + the codes the UI maps
  const ad0 = allAds.data.find((x) => x.ad_set_id === sets.data[0].id); // deterministic: an ad that really belongs to set 0
  const m1 = { user_id: uidA, project_id: P, metric_date: '2026-11-02', campaign_id: c.data.id, ad_set_id: ad0.ad_set_id, ad_id: ad0.id, product_id: p.data.id, spend: 150.25, impressions: 12345, reach: 9000, link_clicks: 200, landing_page_views: 150, add_to_carts: 20, initiate_checkouts: 10, purchases: 3, attributed_value: 2100, refunds: 0, cancelled_orders: 0, rto_orders: 0 };
  const mi = await a.from('daily_ad_metrics').insert(m1).select('id,spend,impressions').single();
  check('metrics row saves; spend and bigint come back as numbers', !mi.error && typeof mi.data.spend === 'number' && typeof mi.data.impressions === 'number', mi.error?.message);
  const dup = await a.from('daily_ad_metrics').insert(m1);
  check('duplicate entity+day gives code 23505 (UI explains it)', dup.error?.code === '23505', dup.error?.code);
  const wrong = await a.from('daily_ad_metrics').insert({ ...m1, metric_date: '2026-11-03', ad_set_id: sets.data[1].id });
  check('ad filed under the wrong ad set is rejected', !!wrong.error);
  const camp = await a.from('daily_ad_metrics').insert({ user_id: uidA, project_id: P, metric_date: '2026-11-02', campaign_id: c.data.id, spend: 1 });
  check('campaign-level row for the same day is a different entity (allowed)', !camp.error, camp.error?.message);

  // PostgREST caps responses at 1000 rows: the loaders must page. Same loop as pageAll in src/lib/load-campaigns.ts.
  const bulk = Array.from({ length: 1200 }, (_, i) => { const d = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10); return { user_id: uidA, project_id: P, metric_date: d, campaign_id: c.data.id, spend: 1 }; });
  for (let i = 0; i < bulk.length; i += 400) { const r = await a.from('daily_ad_metrics').insert(bulk.slice(i, i + 400)); check(`bulk insert chunk ${i / 400 + 1}`, !r.error, r.error?.message); }
  const naive = await a.from('daily_ad_metrics').select('id').eq('project_id', P);
  check('PostgREST really caps a plain select at 1000 rows (why paging exists)', rows(naive) === 1000, `${rows(naive)} rows`);
  const total = (await a.from('daily_ad_metrics').select('id', { count: 'exact', head: true }).eq('project_id', P)).count;
  const all = []; for (let from = 0; ; from += 1000) { const r = await a.from('daily_ad_metrics').select('id,metric_date').eq('project_id', P).order('metric_date', { ascending: false }).order('id').range(from, from + 999); if (r.error) { check('paged read', false, r.error.message); break; } all.push(...r.data); if (r.data.length < 1000) break; }
  check('paging returns every row exactly once', all.length === total && new Set(all.map((r) => r.id)).size === total, `${all.length} rows vs ${total}`);

  // orders: manual form payload (empty strings for optional uuids), edit, duplicate ref, bad status, import
  const ordP = { order_ref: 'PK-1', order_date: '2026-11-02', customer_ref: '', campaign_id: '', discount: 50, shipping_charged: 100, status: 'delivered', payment_status: 'collected', refund_amount: 0 };
  const items = [{ product_id: p.data.id, product_name: 'Ring', quantity: 2, unit_price: 1400.5, unit_cost: 485 }, { product_id: '', product_name: 'Custom', quantity: 1, unit_price: 300, unit_cost: 0 }];
  const costsP = ['delivery', 'return_shipping', 'rto', 'cod_fee', 'gateway_fee', 'other'].map((t) => ({ type: t, amount: t === 'delivery' ? 180 : 0 }));
  const o1 = await a.rpc('save_order', { p_project_id: P, p_id: null, p_order: ordP, p_items: items, p_costs: costsP });
  check('save_order accepts the order-form payload (empty-string ids, zero costs)', !o1.error && typeof o1.data === 'string', o1.error?.message);
  const o1e = await a.rpc('save_order', { p_project_id: P, p_id: o1.data, p_order: { ...ordP, status: 'returned', payment_status: 'refunded' }, p_items: items.slice(0, 1), p_costs: costsP });
  check('editing an order replaces items', !o1e.error && rows(await a.from('order_items').select('id').eq('order_id', o1.data)) === 1, o1e.error?.message);
  const dupO = await a.rpc('save_order', { p_project_id: P, p_id: null, p_order: ordP, p_items: items, p_costs: [] });
  check('duplicate order ID gives code 23505 (UI says "already exists")', dupO.error?.code === '23505', dupO.error?.code);
  const badSt = await a.rpc('save_order', { p_project_id: P, p_id: null, p_order: { ...ordP, order_ref: 'PK-2', status: 'bogus' }, p_items: items, p_costs: [] });
  check('invalid status is rejected', !!badSt.error);
  const noItems = await a.rpc('save_order', { p_project_id: P, p_id: null, p_order: { ...ordP, order_ref: 'PK-3' }, p_items: [], p_costs: [] });
  check('an order without items is rejected', !!noItems.error);

  const imp = await a.rpc('import_orders', { p_project_id: P, p_orders: [
    { order: { ...ordP, order_ref: 'PK-1' }, items, costs: [] },
    { order: { ...ordP, order_ref: 'PK-10', campaign_id: c.data.id }, items, costs: [{ type: 'delivery', amount: 180 }] },
    { order: { ...ordP, order_ref: 'PK-11', status: 'rto', payment_status: 'unpaid' }, items, costs: [{ type: 'rto', amount: 70 }] }] });
  check('import_orders returns {inserted, skipped} as JSON', !imp.error && imp.data?.inserted === 2 && JSON.stringify(imp.data?.skipped) === '["PK-1"]', JSON.stringify(imp.data ?? imp.error));
  const impBad = await a.rpc('import_orders', { p_project_id: P, p_orders: [{ order: { ...ordP, order_ref: 'PK-20' }, items, costs: [] }, { order: { ...ordP, order_ref: 'PK-21', status: 'bogus' }, items, costs: [] }] });
  check('a bad row makes the whole import fail', !!impBad.error && rows(await a.from('orders').select('id').in('order_ref', ['PK-20', 'PK-21'])) === 0);

  // the order loader: orders + items + costs, rejoined client-side
  const [ord, it, co] = await Promise.all([a.from('orders').select('id,order_ref,order_date,discount,shipping_charged,status,payment_status,refund_amount').order('order_date', { ascending: false }).order('id').range(0, 999),
    a.from('order_items').select('order_id,product_id,product_name,quantity,unit_price,unit_cost_snapshot').order('id').range(0, 999), a.from('order_costs').select('order_id,cost_type,amount').order('id').range(0, 999)]);
  check('order, item and cost loaders work and numbers are numbers', !ord.error && !it.error && !co.error && typeof it.data[0].unit_price === 'number' && typeof co.data[0].amount === 'number');

  // budget plan + snapshots as the app saves them
  const bp = await a.from('budget_plans').insert({ user_id: uidA, project_id: P, product_id: p.data.id, name: 'Plan', ad_sets: 5, ads_per_ad_set: 3, daily_budget_per_ad_set: 233.33, testing_days: 7, used_heuristic: true });
  check('budget plan saves', !bp.error, bp.error?.message);
  const snap = await a.from('saved_reports').insert({ user_id: uidA, project_id: P, campaign_id: c.data.id, title: 'Snap', kind: 'campaign_profit', snapshot: { profit: { netProfit: -12.5 }, nested: { a: [1, 2, 3] } } }).select('id').single();
  const back = await a.from('saved_reports').select('snapshot').eq('id', snap.data.id).single();
  check('snapshot JSON round-trips', back.data?.snapshot?.profit?.netProfit === -12.5 && back.data.snapshot.nested.a.length === 3);

  // deleting a campaign cascades to its ad sets, ads and metrics but keeps orders (campaign link cleared)
  const del = await a.from('campaigns').delete().eq('id', c.data.id);
  const left = await Promise.all([a.from('ad_sets').select('id').eq('campaign_id', c.data.id), a.from('ads').select('id').in('ad_set_id', setIds), a.from('daily_ad_metrics').select('id').eq('campaign_id', c.data.id).limit(5), a.from('orders').select('id,campaign_id').eq('order_ref', 'PK-10').single()]);
  check('deleting a campaign cascades and keeps orders untagged', !del.error && rows(left[0]) === 0 && rows(left[1]) === 0 && rows(left[2]) === 0 && left[3].data?.campaign_id === null, del.error?.message);

  // deleting a project removes everything under it; the user's other project is untouched
  const delQ = await a.from('projects').delete().eq('id', Q);
  check('deleting a project works and removes its data', !delQ.error && rows(await a.from('products').select('id').eq('project_id', Q)) === 0);
  check("deleting one project leaves the user's other project intact", rows(await a.from('products').select('id').eq('project_id', P)) >= 1);
}
