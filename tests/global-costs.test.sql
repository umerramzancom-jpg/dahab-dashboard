-- Global store costs (schema 0001-0010). Run on a scratch database from the project root:  psql -f tests/global-costs.test.sql
\set ON_ERROR_STOP on
\i tests/api/stub-auth.sql
\i supabase/migrations/0001_schema.sql
\i supabase/migrations/0002_ownership_integrity.sql
\i supabase/migrations/0003_save_product_costs.sql
\i supabase/migrations/0004_campaign_integrity.sql
\i supabase/migrations/0005_orders_rpc.sql
\i supabase/migrations/0006_sample_data.sql
\i supabase/migrations/0007_projects.sql
\i supabase/migrations/0008_integrations.sql
\i supabase/migrations/0009_service_role_grants.sql
\i supabase/migrations/0010_global_costs.sql
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
insert into products (id, user_id, project_id, name, sku, selling_price) values ('aaaa0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Manual ring', 'SKU-1', 500);
-- a LEGACY cost row written before 0010 semantics: it must stay a custom override, untouched
insert into product_costs (user_id, project_id, product_id, cost_key, basis, value) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'aaaa0001-0000-0000-0000-000000000001', 'packaging', 'fixed', 30);
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');

-- ============ 1. store_cost_settings: ownership, validation, extensibility ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  assert (select mode from product_costs where cost_key = 'packaging') = 'custom', 'legacy product cost should default to custom';
  insert into store_cost_settings (user_id, project_id, cost_key, enabled, fixed_amount, pct, allocation) values
    (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'packaging', true, 100, 0, 'per_order'),
    (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'cod_fee', true, 50, 2, 'per_order'),
    (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'extra_insurance', true, 0, 1.5, 'per_order');      -- a future cost needs no schema change
  blocked := false; begin insert into store_cost_settings (user_id, project_id, cost_key) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'bogus'); exception when check_violation then blocked := true; end; assert blocked, 'arbitrary cost key accepted';
  blocked := false; begin insert into store_cost_settings (user_id, project_id, cost_key, pct) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'refund_provision', 101); exception when check_violation then blocked := true; end; assert blocked, 'pct > 100 accepted';
  blocked := false; begin insert into store_cost_settings (user_id, project_id, cost_key, fixed_amount) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'refund_provision', -1); exception when check_violation then blocked := true; end; assert blocked, 'negative amount accepted';
  blocked := false; begin insert into store_cost_settings (user_id, project_id, cost_key) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'packaging'); exception when unique_violation then blocked := true; end; assert blocked, 'duplicate global cost accepted';
  blocked := false; begin insert into store_cost_settings (user_id, project_id, cost_key) values (auth.uid(), '22222222-0000-0000-0000-00000000000b', 'packaging'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'A wrote into B project';
  blocked := false; begin update store_cost_settings set project_id = '22222222-0000-0000-0000-00000000000b' where cost_key = 'packaging'; exception when others then blocked := true; end; assert blocked, 'global cost moved to another project';
  update store_cost_settings set enabled = false where cost_key = 'cod_fee'; update store_cost_settings set enabled = true where cost_key = 'cod_fee';
  assert (select count(*) from store_cost_settings) = 3, 'A should see only own settings';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from store_cost_settings) = 0, 'B sees A global costs'; assert (select count(*) from product_costs) = 0, 'B sees A product costs'; end $$;
reset role; set role anon;
do $$ begin assert (select count(*) from store_cost_settings) = 0, 'anon sees global costs'; end $$;

-- ============ 2. product overrides: inherit (no row) / custom / exclude ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; pid uuid := 'aaaa0001-0000-0000-0000-000000000001'; begin
  blocked := false; begin insert into product_costs (user_id, project_id, product_id, cost_key, basis, value, mode) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', pid, 'cod_fee', 'fixed', 10, 'exclude'); exception when check_violation then blocked := true; end; assert blocked, 'exclude row with a value accepted';
  perform replace_product_costs(pid, array['sourcing','packaging','cod_fee','extra_insurance'],
    '[{"key":"sourcing","basis":"fixed","value":200},{"key":"packaging","basis":"fixed","value":0,"mode":"exclude"},{"key":"cod_fee","basis":"fixed","value":25,"mode":"custom"}]'::jsonb);
  assert (select mode from product_costs where product_id = pid and cost_key = 'packaging') = 'exclude', 'exclude not stored';
  assert (select value from product_costs where product_id = pid and cost_key = 'packaging') = 0, 'exclude should store 0';
  assert (select mode from product_costs where product_id = pid and cost_key = 'cod_fee') = 'custom' and (select count(*) from product_costs where product_id = pid and cost_key = 'extra_insurance') = 0, 'inherit must store no row';
  assert (select unit_cost_snapshot_ok from (select product_unit_cost(pid, 500) = 200 as unit_cost_snapshot_ok) x), 'an excluded packaging row must add nothing to the unit cost';
  blocked := false; begin insert into product_costs (user_id, project_id, product_id, cost_key, basis, value) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', pid, 'not_a_cost', 'fixed', 1); exception when check_violation then blocked := true; end; assert blocked, 'arbitrary product cost key accepted';
  insert into product_costs (user_id, project_id, product_id, cost_key, basis, value) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', pid, 'extra_insurance', 'pct_selling_price', 1);
end $$;

-- ============ 3. targets ============
do $$ declare blocked boolean; begin
  update projects set target_profit_per_order = 150, target_margin_pct = 20, budget_multiplier_low = 2, budget_multiplier_high = 3 where id = '11111111-0000-0000-0000-00000000000a';
  blocked := false; begin update projects set target_margin_pct = 100 where id = '11111111-0000-0000-0000-00000000000a'; exception when check_violation then blocked := true; end; assert blocked, 'margin 100% accepted';
  blocked := false; begin update projects set budget_multiplier_high = 1 where id = '11111111-0000-0000-0000-00000000000a'; exception when check_violation then blocked := true; end; assert blocked, 'high multiplier below low accepted';
  blocked := false; begin update projects set target_profit_per_order = -5 where id = '11111111-0000-0000-0000-00000000000a'; exception when check_violation then blocked := true; end; assert blocked, 'negative desired profit accepted';
end $$;

-- ============ 4. order snapshot of global costs ============
reset role; set role service_role;
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('1a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'shop-a.example');
do $$ declare r jsonb; o jsonb; ref text := '1a000000-0000-0000-0000-000000000001';
  base text := '"external_id":"500","number":"5000","date":"2026-11-02","discount":0,"shipping_charged":0,"refund_amount":0,"payment_method":"cod","items":[{"external_id":"l1","product_external_id":null,"name":"Ring","quantity":2,"unit_price":750},{"external_id":"l2","product_external_id":null,"name":"Chain","quantity":1,"unit_price":300}]';
  gc int := 0;
begin
  -- new order, shipped: packaging snapshot written once (one charge for a 3-unit order), flat default for delivery kept
  o := ('{' || base || ',"status":"shipped","payment_status":"unpaid","default_costs":[{"type":"delivery","amount":150}],"global_costs":[{"type":"packaging","amount":100}]}')::jsonb;
  r := sync_upsert_orders(ref::uuid, jsonb_build_array(o)); assert (r->>'inserted')::int = 1 and jsonb_array_length(r->'failed') = 0, r::text;
  assert (select amount from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'packaging' and c.source = 'global') = 100, 'global packaging snapshot missing';
  assert (select count(*) from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'packaging') = 1, 'packaging charged more than once';
  -- the same order re-read with the same status but CHANGED global settings: history must not move
  o := ('{' || base || ',"status":"shipped","payment_status":"unpaid","default_costs":[{"type":"delivery","amount":150}],"global_costs":[{"type":"packaging","amount":999}]}')::jsonb;
  r := sync_upsert_orders(ref::uuid, jsonb_build_array(o));
  assert (select amount from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'packaging') = 100, 'a plain re-read rewrote the global cost snapshot';
  -- status change: snapshot is recomputed with current settings (cod fee now applies)
  o := ('{' || base || ',"status":"delivered","payment_status":"collected","default_costs":[{"type":"delivery","amount":150}],"global_costs":[{"type":"packaging","amount":120},{"type":"cod_fee","amount":70},{"type":"extra_insurance","amount":15}]}')::jsonb;
  r := sync_upsert_orders(ref::uuid, jsonb_build_array(o));
  assert (select amount from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'cod_fee' and c.source = 'global') = 70, 'cod fee not added on status change';
  assert (select amount from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'packaging') = 120, 'status change should refresh the snapshot';
  assert (select count(*) from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'extra_insurance') = 1, 'extra store cost not stored';
  assert (select c.source from order_costs c join orders x on x.id = c.order_id where x.external_id = '500' and c.cost_type = 'delivery') = 'default', 'flat default must stay a default';
end $$;
-- a cost the user typed always wins, even over a later status change
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ begin
  update order_costs set amount = 80 where cost_type = 'packaging' and order_id = (select id from orders where external_id = '500');
  assert (select source from order_costs where cost_type = 'packaging' and order_id = (select id from orders where external_id = '500')) = 'manual', 'user edit not marked manual';
end $$;
reset role; set role service_role;
do $$ declare o jsonb; r jsonb; begin
  o := '{"external_id":"500","number":"5000","date":"2026-11-02","discount":0,"shipping_charged":0,"refund_amount":0,"payment_method":"cod","status":"returned","payment_status":"refunded","default_costs":[],"global_costs":[{"type":"packaging","amount":500}],
        "items":[{"external_id":"l1","product_external_id":null,"name":"Ring","quantity":2,"unit_price":750},{"external_id":"l2","product_external_id":null,"name":"Chain","quantity":1,"unit_price":300}]}'::jsonb;
  r := sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o));
  assert (select amount from order_costs where cost_type = 'packaging' and order_id = (select id from orders where external_id = '500')) = 80, 'a manual cost was overwritten by the snapshot';
  assert (select count(*) from order_costs where cost_type in ('cod_fee','extra_insurance') and order_id = (select id from orders where external_id = '500')) = 0, 'global costs that no longer apply should be removed';
  -- cancelled: nothing global remains
  o := jsonb_set(o, '{status}', '"cancelled"'); o := jsonb_set(o, '{global_costs}', '[]'::jsonb);
  perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o));
  assert (select count(*) from order_costs where source = 'global' and order_id = (select id from orders where external_id = '500')) = 0, 'cancelled order keeps global costs';
  -- an order synced with NO global costs behaves exactly as before 0010
  o := '{"external_id":"501","number":"5001","date":"2026-11-03","discount":0,"shipping_charged":0,"refund_amount":0,"payment_method":"bacs","status":"delivered","payment_status":"collected","default_costs":[{"type":"delivery","amount":150}],
        "items":[{"external_id":"m1","product_external_id":null,"name":"x","quantity":1,"unit_price":100}]}'::jsonb;
  perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o));
  assert (select count(*) from order_costs where order_id = (select id from orders where external_id = '501')) = 1, 'order without global costs should only carry its defaults';
end $$;

-- ============ 5. nothing existing was rewritten by enabling global costs ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ begin assert (select value from product_costs where product_id = 'aaaa0001-0000-0000-0000-000000000001' and cost_key = 'cod_fee') = 25, 'product override changed'; end $$;
select ' GLOBAL COST TESTS PASSED' as result;
