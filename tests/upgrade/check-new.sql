\set ON_ERROR_STOP on
do $$
declare tn text; n bigint; r record;
begin
  -- projects: one each for users that had data, none for the empty user
  assert (select count(*) from projects) = 2, 'expected 2 projects';
  assert not exists (select 1 from projects where user_id = 'cccccccc-0000-0000-0000-00000000000c'), 'empty user got a project';
  select * into r from projects where user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
  assert r.name = 'DAHAB' and r.business_name = 'DAHAB' and r.currency = 'PKR' and r.timezone = 'Asia/Karachi', 'A project fields: ' || r::text;
  select * into r from projects where user_id = 'bbbbbbbb-0000-0000-0000-00000000000b';
  assert r.name = 'My business' and r.currency = 'USD' and r.timezone = 'UTC', 'B project fields: ' || r::text;

  foreach tn in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    -- nothing lost
    execute format('select count(*) from %I', tn) into n;
    assert n = (select s.n from _snap s where s.t = tn), tn || ': row count changed';
    -- every row sits in a project owned by the same user
    execute format('select count(*) from %I x join projects p on p.id = x.project_id and p.user_id = x.user_id', tn) into n;
    assert n = (select s.n from _snap s where s.t = tn), tn || ': rows not in the owner''s project';
  end loop;

  -- parents and children agree on the project
  assert not exists (select 1 from ad_sets a join campaigns c on c.id = a.campaign_id where a.project_id <> c.project_id), 'ad_sets/campaigns project mismatch';
  assert not exists (select 1 from ads a join ad_sets s on s.id = a.ad_set_id where a.project_id <> s.project_id), 'ads/ad_sets project mismatch';
  assert not exists (select 1 from order_items i join orders o on o.id = i.order_id where i.project_id <> o.project_id), 'items/orders project mismatch';
  assert not exists (select 1 from daily_ad_metrics m join campaigns c on c.id = m.campaign_id where m.project_id <> c.project_id), 'metrics/campaigns project mismatch';
  assert not exists (select 1 from product_costs k join products p on p.id = k.product_id where k.project_id <> p.project_id), 'costs/products project mismatch';

  -- the backfill must not have rewritten updated_at
  foreach tn in array array['products','campaigns','ad_sets','ads','orders'] loop
    execute format('select count(*) from %I where updated_at > (select last_updated from _snap where t = %L)', tn, tn) into n;
    assert n = 0, tn || ': updated_at was changed by the migration';
  end loop;

  -- old uniqueness replaced by per-project uniqueness
  assert (select count(*) from pg_constraint where conname in ('products_user_id_sku_key', 'orders_user_id_order_ref_key')) = 0, 'old unique constraints remain';
  assert (select count(*) from pg_constraint where conname in ('products_project_sku_key', 'orders_project_order_ref_key')) = 2, 'new unique constraints missing';
  assert (select count(*) from pg_proc where proname in ('save_order', 'import_orders', 'seed_sample_data', 'delete_sample_data')) = 4, 'old function signatures still exist';
  assert (select plan from profiles where id = 'aaaaaaaa-0000-0000-0000-00000000000a') = 'free';
end $$;

-- the upgraded data works with the new functions, as the owner (RLS on)
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare pid uuid := (select id from projects); d jsonb;
begin
  assert (select count(*) from products) = 4, 'A should see 3 sample + 1 manual product';
  d := delete_sample_data(pid);
  assert (d->>'products')::int = 3 and (d->>'orders')::int = 24, 'sample delete counts: ' || d::text;
  assert (select count(*) from products) = 1 and (select name from products) = 'Manual Ring', 'manual product lost';
  assert (select count(*) from orders) = 1 and (select order_ref from orders) = 'REAL-1', 'manual order lost';
  assert (select count(*) from budget_plans) = 1 and (select count(*) from saved_reports) = 1, 'plans / snapshots lost';
  assert (select count(*) from product_costs) = 1, 'manual product cost lost';
  assert (select count(*) from campaigns where source <> 'manual' or integration_id is not null) = 0 and (select count(*) from daily_ad_metrics where source <> 'manual' or integration_id is not null) = 0, 'existing campaigns / ad results must all stay manual after 0011';
  perform seed_sample_data(pid);
  assert (select count(*) from products where is_sample) = 3, 'sample data could not be reloaded';
end $$;
-- 0012: customers exist, existing orders are untouched and simply have no customer yet
do $$ begin
  assert to_regclass('public.customers') is not null and to_regclass('public.customer_identities') is not null, 'CRM tables missing';
  assert (select count(*) from orders where customer_id is not null) = 0, 'existing orders must not be linked to customers by the migration';
  assert (select count(*) from customers) = 0, 'migration must not invent customers';
end $$;
reset role;
select 'UPGRADE TEST PASSED' as result;
