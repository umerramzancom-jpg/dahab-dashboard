-- Populate a pre-0007 database (schema 0001-0006): A has data in EVERY table, B a little, C nothing.
\set ON_ERROR_STOP on
grant usage on schema public to authenticated; grant all on all tables in schema public to authenticated;
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"User A"}'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"User B"}'),
  ('cccccccc-0000-0000-0000-00000000000c', 'c@x.test', '{"full_name":"User C"}');
update profiles set business_name = 'DAHAB', preferred_currency = 'PKR' where id = 'aaaaaaaa-0000-0000-0000-00000000000a';
update profiles set preferred_currency = 'USD' where id = 'bbbbbbbb-0000-0000-0000-00000000000b';

set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
select seed_sample_data();   -- products, costs, campaign, ad sets, ads, metrics, orders, items, order costs
insert into products (user_id, name, sku, selling_price) values (auth.uid(), 'Manual Ring', 'M-1', 900);
select replace_product_costs((select id from products where sku = 'M-1'), array['sourcing'], '[{"key":"sourcing","basis":"fixed","value":300}]'::jsonb);
insert into budget_plans (user_id, name, ad_sets, ads_per_ad_set, daily_budget_per_ad_set, testing_days) values (auth.uid(), 'Plan', 5, 3, 150, 7);
insert into saved_reports (user_id, title, snapshot) values (auth.uid(), 'Old snapshot', '{"k": 1}');
select save_order(null, '{"order_ref":"REAL-1","order_date":"2026-11-02","status":"delivered","payment_status":"collected"}'::jsonb,
  '[{"product_name":"Manual Ring","quantity":1,"unit_price":900,"unit_cost":300}]'::jsonb, '[{"type":"delivery","amount":150}]'::jsonb);

reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into products (user_id, name, sku, selling_price) values (auth.uid(), 'B Product', 'M-1', 50);   -- same SKU as A: legal across users
select save_order(null, '{"order_ref":"REAL-1","order_date":"2026-11-02"}'::jsonb, '[{"product_name":"B Product","quantity":1,"unit_price":50}]'::jsonb, '[]'::jsonb);
reset role;

-- snapshot what exists before the upgrade
create table _snap (t text primary key, n bigint, last_updated timestamptz);
do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('insert into _snap select %L, count(*), %s from %I', t,
      case when t in ('products','campaigns','ad_sets','ads','orders') then 'max(updated_at)' else 'null' end, t);
  end loop;
end $$;
