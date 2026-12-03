-- Integrations layer (schema 0001-0008). Run on a scratch database from the project root:  psql -f tests/integrations.test.sql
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
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');

-- ============ setup: projects, a manual product and a manual order that will collide with imports ============
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
insert into products (id, user_id, project_id, name, sku, selling_price) values ('aaaa0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Manual ring', 'SKU-1', 500);
select save_order('11111111-0000-0000-0000-00000000000a', null, '{"order_ref":"1002","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"m","quantity":1,"unit_price":5}]'::jsonb, '[]'::jsonb);
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'EUR', 'Europe/Berlin');

-- ============ 1. integrations and secrets: the browser can read status, never credentials, never write ============
reset role; set role service_role;
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values
  ('1a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'shop-a.example');
insert into integration_secrets (integration_id, user_id, ciphertext) values ('1a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'v1:ciphertext');
insert into sync_runs (integration_id, user_id, project_id, trigger, status) values ('1a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'success');

reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  assert (select count(*) from integrations) = 1 and (select count(*) from sync_runs) = 1, 'owner cannot see own integration / history';
  blocked := false; begin perform 1 from integration_secrets; exception when insufficient_privilege then blocked := true; end; assert blocked, 'credentials are readable through the API';
  blocked := false; begin insert into integration_secrets (integration_id, user_id, ciphertext) values ('1a000000-0000-0000-0000-000000000001', auth.uid(), 'x'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'credentials writable through the API';
  blocked := false; begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'x', 'evil.example'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user created an integration directly';
  blocked := false; begin update integrations set status = 'connected', last_error = null; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user updated an integration directly';
  blocked := false; begin delete from integrations; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user deleted an integration directly';
  blocked := false; begin insert into sync_runs (integration_id, user_id, project_id, trigger) values ('1a000000-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'manual'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user forged a sync run';
  blocked := false; begin perform sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[]'::jsonb); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user can call sync_upsert_products';
  blocked := false; begin perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', '[]'::jsonb); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user can call sync_upsert_orders';
  blocked := false; begin perform rate_limit_hit('k', 1, 60); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user can call rate_limit_hit';
  blocked := false; begin perform try_lock_integration('1a000000-0000-0000-0000-000000000001', 60); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user can take a sync lock';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from integrations) = 0 and (select count(*) from sync_runs) = 0, 'B sees A integrations'; end $$;
reset role; set role anon;
do $$ declare blocked boolean; begin
  assert (select count(*) from integrations) = 0, 'anon sees integrations';
  blocked := false; begin perform 1 from integration_secrets; exception when insufficient_privilege then blocked := true; end; assert blocked, 'anon reads credentials';
end $$;

-- ============ 2. plan limit, immutability, currency lock ============
reset role; set role service_role;
do $$ declare blocked boolean; begin
  begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'dup', 'shop-a.example'); raise exception 'same store connected twice';
  exception when unique_violation then null; end;
  insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values
    ('1a000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 's2', 'shop-2.example'),
    ('1a000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 's3', 'shop-3.example'),
    ('1a000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 's4', 'shop-4.example');   -- 4 = free plan limit
  begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 's5', 'shop-5.example'); raise exception 'integration limit not enforced';
  exception when sqlstate '53400' then null; end;
  begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values ('bbbbbbbb-0000-0000-0000-00000000000b', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'x', 'x.example'); raise exception 'integration in another user''s project';
  exception when insufficient_privilege then null; end;
  begin update integrations set external_account_id = 'other.example' where id = '1a000000-0000-0000-0000-000000000004'; raise exception 'account changed';
  exception when sqlstate '23514' then null; end;
  -- disconnecting frees a slot; reconnecting needs one
  update integrations set status = 'disconnected' where id = '1a000000-0000-0000-0000-000000000004';
  assert (select disconnected_at is not null from integrations where id = '1a000000-0000-0000-0000-000000000004'), 'disconnected_at not set';
  insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('1a000000-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 's5', 'shop-5.example');
  begin update integrations set status = 'connected' where id = '1a000000-0000-0000-0000-000000000004'; raise exception 'reconnect ignored the limit';
  exception when sqlstate '53400' then null; end;
  delete from integrations where id = '1a000000-0000-0000-0000-000000000005';
  update integrations set status = 'connected' where id = '1a000000-0000-0000-0000-000000000004';
  assert (select disconnected_at is null from integrations where id = '1a000000-0000-0000-0000-000000000004'), 'disconnected_at not cleared';
  delete from integrations where id in ('1a000000-0000-0000-0000-000000000002', '1a000000-0000-0000-0000-000000000003', '1a000000-0000-0000-0000-000000000004');
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ begin
  begin update projects set currency = 'USD' where id = '11111111-0000-0000-0000-00000000000a'; raise exception 'currency changed with integrations';
  exception when sqlstate '23514' then null; end;
  update projects set name = 'Shop A renamed', timezone = 'Asia/Dubai' where id = '11111111-0000-0000-0000-00000000000a';        -- other fields stay editable
  update projects set name = 'Shop A', timezone = 'Asia/Karachi' where id = '11111111-0000-0000-0000-00000000000a';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
update projects set currency = 'USD' where id = '22222222-0000-0000-0000-00000000000b';   -- a project without integrations may change currency

-- ============ 3. product import ============
reset role; set role service_role;
do $$ declare r jsonb; begin
  r := sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[
    {"external_id":"p:10","name":"Ring","sku":"SKU-1","price":700,"status":"active","category":"Rings","image_url":""},
    {"external_id":"v:21","name":"Chain - Gold","sku":"CH-1","price":300,"status":"active","category":"","image_url":"https://x.example/a.jpg"},
    {"external_id":"v:22","name":"Chain - Silver","sku":null,"price":250,"status":"inactive","category":"","image_url":""}]'::jsonb);
  assert (r->>'inserted')::int = 3 and (r->>'updated')::int = 0, 'first import: ' || r::text;
  assert (select sku from products where external_id = 'p:10') = 'SKU-1#p:10', 'SKU collision with a manual product should get a unique suffix';
  assert (select sku from products where id = 'aaaa0001-0000-0000-0000-000000000001') = 'SKU-1', 'manual product was touched';
  assert (select count(*) from products where source = 'woocommerce') = 3 and (select count(*) from products) = 4, 'product counts';
  r := sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[{"external_id":"p:10","name":"Ring v2","sku":"SKU-1","price":750,"status":"active","category":"Rings","image_url":""}]'::jsonb);
  assert (r->>'inserted')::int = 0 and (r->>'updated')::int = 1, 'second import should update, not duplicate: ' || r::text;
  assert (select selling_price from products where external_id = 'p:10') = 750 and (select name from products where external_id = 'p:10') = 'Ring v2', 'update not applied';
  assert (select count(*) from products where source = 'woocommerce') = 3, 'duplicates created';
  -- a complete pass marks products that disappeared from the store inactive, never deletes them
  assert sync_finish_products('1a000000-0000-0000-0000-000000000001', now() + interval '1 minute') = 2, 'only the 2 active imported products should be deactivated';
  assert (select count(*) from products where source = 'woocommerce') = 3 and (select status from products where id = 'aaaa0001-0000-0000-0000-000000000001') = 'active', 'finish touched the wrong rows';
  perform sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[{"external_id":"p:10","name":"Ring v2","sku":"SKU-1","price":750,"status":"active"}]'::jsonb);
  assert (select status from products where external_id = 'p:10') = 'active', 'a returning product should be reactivated';
end $$;

-- ============ 4. imported products belong to the integration ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  blocked := false; begin update products set name = 'hacked' where external_id = 'p:10'; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user edited an imported product name';
  blocked := false; begin update products set selling_price = 1 where external_id = 'p:10'; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user edited an imported price';
  blocked := false; begin delete from products where external_id = 'p:10'; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user deleted an imported product';
  blocked := false; begin insert into products (user_id, project_id, name, selling_price, source) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'fake', 1, 'woocommerce'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user forged an imported product';
  blocked := false; begin update products set source = 'woocommerce' where id = 'aaaa0001-0000-0000-0000-000000000001'; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user changed a product origin';
  blocked := false; begin update products set integration_id = '1a000000-0000-0000-0000-000000000001' where id = 'aaaa0001-0000-0000-0000-000000000001'; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user attached a manual product to an integration';
  update products set name = 'Manual ring 2' where id = 'aaaa0001-0000-0000-0000-000000000001';           -- manual products stay editable
  update products set name = 'Manual ring' where id = 'aaaa0001-0000-0000-0000-000000000001';
end $$;

-- ============ 5. order import ============
reset role; set role service_role;
do $$ declare r jsonb; o1 jsonb; begin
  o1 := '{"external_id":"100","number":"1001","date":"2026-11-02","customer_ref":"woo-customer-7","discount":50,"shipping_charged":100,"status":"delivered","payment_status":"collected","refund_amount":0,"payment_method":"cod",
    "items":[{"external_id":"l1","product_external_id":"p:10","name":"Ring","quantity":2,"unit_price":750},{"external_id":"l2","product_external_id":"v:21","name":"Chain","quantity":1,"unit_price":300},{"external_id":"l3","product_external_id":null,"name":"Deleted product","quantity":1,"unit_price":50}],
    "default_costs":[{"type":"delivery","amount":150},{"type":"cod_fee","amount":30}]}'::jsonb;
  r := sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o1,
    '{"external_id":"101","number":"1002","date":"2026-11-03","status":"pending","payment_status":"unpaid","discount":0,"shipping_charged":0,"refund_amount":0,"items":[{"external_id":"l9","product_external_id":"p:10","name":"Ring","quantity":1,"unit_price":750}],"default_costs":[]}'::jsonb,
    '{"external_id":"102","number":"1003","date":"not-a-date","status":"pending","payment_status":"unpaid","discount":0,"shipping_charged":0,"refund_amount":0,"items":[{"external_id":"l8","product_external_id":null,"name":"x","quantity":1,"unit_price":1}],"default_costs":[]}'::jsonb));
  assert (r->>'inserted')::int = 2 and jsonb_array_length(r->'failed') = 1 and r->'failed'->0->>'external_id' = '102', 'batch result: ' || r::text;
  assert (select count(*) from orders where source = 'woocommerce') = 2, 'bad order should be skipped, others kept';
  assert (select order_ref from orders where external_id = '101') like '1002-%' and (select count(*) from orders where order_ref = '1002' and source = 'manual') = 1, 'order-number collision not handled';
  assert (select count(*) from order_items i join orders o on o.id = i.order_id where o.external_id = '100') = 3, 'items not imported';
  assert (select bool_and(cost_pending and unit_cost_snapshot = 0) from order_items i join orders o on o.id = i.order_id where o.external_id = '100'), 'new lines without product cost should be pending with cost 0';
  assert (select count(*) from order_costs c join orders o on o.id = c.order_id where o.external_id = '100' and c.source = 'default') = 2, 'default costs missing';
  assert (select product_id is null from order_items where external_id = 'l3'), 'line of a deleted product should have no product';
  r := sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o1));
  assert (r->>'inserted')::int = 0 and (r->>'updated')::int = 1 and (select count(*) from orders where source = 'woocommerce') = 2 and (select count(*) from order_items i join orders o on o.id = i.order_id where o.external_id = '100') = 3, 're-import duplicated rows: ' || r::text;
end $$;

-- ============ 6. costs: pending lines, stable history, manual wins ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare pid uuid := (select id from products where external_id = 'p:10'); begin
  perform replace_product_costs(pid, array['sourcing','packaging','insert','other'], '[{"key":"sourcing","basis":"fixed","value":250},{"key":"packaging","basis":"pct_selling_price","value":2}]'::jsonb);
  assert (select unit_cost_snapshot from order_items where external_id = 'l1') = 250 + 15, 'pending line should be costed from the saved product costs (250 + 2% of 750)';
  assert (select not cost_pending from order_items where external_id = 'l1') and (select cost_pending from order_items where external_id = 'l2') and (select cost_pending from order_items where external_id = 'l3'), 'only lines of the costed product should be cleared';
  perform replace_product_costs(pid, array['sourcing','packaging','insert','other'], '[{"key":"sourcing","basis":"fixed","value":400}]'::jsonb);
  assert (select unit_cost_snapshot from order_items where external_id = 'l1') = 265, 'changing costs later must not rewrite an already costed line';
end $$;
reset role; set role service_role;
do $$ declare o jsonb; begin
  -- the order is later marked returned in the store: the status changes, known lines keep their snapshot, defaults follow the status
  o := '{"external_id":"100","number":"1001","date":"2026-11-02","status":"returned","payment_status":"refunded","discount":50,"shipping_charged":100,"refund_amount":0,"payment_method":"cod",
    "items":[{"external_id":"l1","product_external_id":"p:10","name":"Ring","quantity":2,"unit_price":750},{"external_id":"l2","product_external_id":"v:21","name":"Chain","quantity":1,"unit_price":300},{"external_id":"l3","product_external_id":null,"name":"Deleted product","quantity":1,"unit_price":50}],
    "default_costs":[{"type":"delivery","amount":150},{"type":"return_shipping","amount":120}]}'::jsonb;
  perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array(o));
  assert (select status from orders where external_id = '100') = 'returned', 'status not synced';
  assert (select unit_cost_snapshot from order_items where external_id = 'l1') = 265 and (select cost_pending from order_items where external_id = 'l2'), 'resync changed a stored snapshot / pending flag';
  assert (select array_agg(cost_type order by cost_type) from order_costs c join orders ord on ord.id = c.order_id where ord.external_id = '100') = array['delivery','return_shipping'], 'default costs should follow the new status';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare oid uuid := (select id from orders where external_id = '100'); n int; begin
  perform set_order_costs(oid, '[{"type":"delivery","amount":0},{"type":"other","amount":40}]'::jsonb);
  assert (select source from order_costs where order_id = oid and cost_type = 'delivery') = 'manual' and (select amount from order_costs where order_id = oid and cost_type = 'delivery') = 0, 'manual zero override not stored';
  update order_costs set amount = 99 where order_id = oid and cost_type = 'return_shipping';
  assert (select source from order_costs where order_id = oid and cost_type = 'return_shipping') = 'manual', 'editing a default cost should make it manual';
end $$;
reset role; set role service_role;
do $$ declare oid uuid := (select id from orders where external_id = '100'); begin
  perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', jsonb_build_array('{"external_id":"100","number":"1001","date":"2026-11-02","status":"returned","payment_status":"refunded","discount":50,"shipping_charged":100,"refund_amount":0,
    "items":[{"external_id":"l1","product_external_id":"p:10","name":"Ring","quantity":2,"unit_price":750}],"default_costs":[{"type":"delivery","amount":150},{"type":"cod_fee","amount":30}]}'::jsonb));
  assert (select amount from order_costs where order_id = oid and cost_type = 'delivery') = 0, 'a sync overwrote a manual cost';
  assert (select amount from order_costs where order_id = oid and cost_type = 'return_shipping') = 99, 'a sync removed a manual cost';
  assert (select amount from order_costs where order_id = oid and cost_type = 'cod_fee') = 30 and (select source from order_costs where order_id = oid and cost_type = 'cod_fee') = 'default', 'new default cost missing';
  assert (select count(*) from order_items where order_id = oid) = 1, 'items no longer in the store should be removed';
end $$;

-- ============ 7. imported orders belong to the integration (campaign tag and costs remain the user's) ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into campaigns (id, user_id, project_id, name) values ('cccc0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Camp');
do $$ declare blocked boolean; oid uuid := (select id from orders where external_id = '100'); iid uuid := (select id from order_items where order_id = (select id from orders where external_id = '100') limit 1); begin
  blocked := false; begin update orders set status = 'delivered' where id = oid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user edited an imported order status';
  blocked := false; begin update orders set discount = 0 where id = oid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user edited an imported order discount';
  blocked := false; begin delete from orders where id = oid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user deleted an imported order';
  blocked := false; begin insert into order_items (user_id, project_id, order_id, product_name, quantity, unit_price) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', oid, 'x', 1, 1); exception when insufficient_privilege then blocked := true; end; assert blocked, 'user added an item to an imported order';
  blocked := false; begin update order_items set quantity = 9 where id = iid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user edited an imported item';
  blocked := false; begin delete from order_items where id = iid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user deleted an imported item';
  blocked := false; begin perform save_order('11111111-0000-0000-0000-00000000000a', oid, '{"order_ref":"1001","order_date":"2026-11-02"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb); exception when insufficient_privilege then blocked := true; end; assert blocked, 'save_order edited an imported order';
  blocked := false; begin update orders set source = 'manual' where id = oid; exception when insufficient_privilege then blocked := true; end; assert blocked, 'user converted an imported order to manual';
  update orders set campaign_id = 'cccc0001-0000-0000-0000-000000000001' where id = oid;                       -- allowed: tagging
  assert (select campaign_id from orders where id = oid) is not null, 'campaign tag not saved';
  update order_items set unit_cost_snapshot = 10 where id = iid;                                                -- allowed: product cost
  -- a manual order can still be deleted (its items cascade even though item deletes are guarded)
  delete from orders where order_ref = '1002' and source = 'manual';
  assert (select count(*) from orders where order_ref = '1002' and source = 'manual') = 0, 'manual order could not be deleted';
  assert apply_costs_to_past_orders((select id from products where external_id = 'p:10')) = 2, 'apply_costs_to_past_orders should re-cost both lines of the product (orders 100 and 101)';
  assert (select unit_cost_snapshot from order_items where external_id = 'l1') = 400, 'applied cost should be the current 400';
end $$;

-- ============ 8. user B cannot reach any of it ============
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ declare blocked boolean; begin
  assert (select count(*) from orders) = 0 and (select count(*) from products) = 0 and (select count(*) from order_items) = 0 and (select count(*) from order_costs) = 0, 'B sees A data';
  blocked := false; begin perform set_order_costs((select id from orders limit 1), '[]'::jsonb); exception when insufficient_privilege then blocked := true; end;
  blocked := false; begin perform set_order_costs('00000000-0000-0000-0000-000000000000', '[]'::jsonb); exception when insufficient_privilege then blocked := true; end; assert blocked, 'set_order_costs on a foreign order';
  blocked := false; begin perform apply_costs_to_past_orders('aaaa0001-0000-0000-0000-000000000001'); exception when insufficient_privilege then blocked := true; end; assert blocked, 'apply_costs on a foreign product';
end $$;

-- ============ 9. server helpers ============
reset role; set role service_role;
do $$ begin
  assert rate_limit_hit('t', 3, 60) and rate_limit_hit('t', 3, 60) and rate_limit_hit('t', 3, 60) and not rate_limit_hit('t', 3, 60), 'rate limit';
  assert rate_limit_hit('other', 3, 60), 'rate limit keys must be independent';
  assert try_lock_integration('1a000000-0000-0000-0000-000000000001', 60) and not try_lock_integration('1a000000-0000-0000-0000-000000000001', 60), 'lock should be exclusive';
  update integrations set sync_lock_until = null where id = '1a000000-0000-0000-0000-000000000001';
  assert try_lock_integration('1a000000-0000-0000-0000-000000000001', 60), 'lock should be reacquirable after release';
  update integrations set sync_lock_until = now() - interval '1 second' where id = '1a000000-0000-0000-0000-000000000001';
  assert try_lock_integration('1a000000-0000-0000-0000-000000000001', 60), 'an expired lock should be reacquirable';
end $$;

-- ============ 10. disconnect keeps history; reconnect resumes; cascade on project delete ============
do $$ declare blocked boolean; begin
  delete from integration_secrets where integration_id = '1a000000-0000-0000-0000-000000000001';
  update integrations set status = 'disconnected' where id = '1a000000-0000-0000-0000-000000000001';
  assert (select count(*) from products where source = 'woocommerce') = 3 and (select count(*) from orders where source = 'woocommerce') = 2, 'disconnecting must keep imported history';
  blocked := false; begin perform sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[]'::jsonb); exception when sqlstate 'P0002' then blocked := true; end; assert blocked, 'sync ran for a disconnected integration';
  blocked := false; begin perform sync_upsert_orders('1a000000-0000-0000-0000-000000000001', '[]'::jsonb); exception when sqlstate 'P0002' then blocked := true; end; assert blocked, 'order sync ran for a disconnected integration';
  update integrations set status = 'connected' where id = '1a000000-0000-0000-0000-000000000001';
  assert (sync_upsert_products('1a000000-0000-0000-0000-000000000001', '[]'::jsonb)->>'inserted')::int = 0, 'reconnected integration cannot sync';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
delete from projects where id = '11111111-0000-0000-0000-00000000000a';
reset role; set role service_role;
do $$ begin
  assert (select count(*) from integrations) = 0 and (select count(*) from integration_secrets) = 0 and (select count(*) from sync_runs) = 0, 'deleting a project left integration data behind';
  assert (select count(*) from products) = 0 and (select count(*) from orders) = 0, 'deleting a project left business data behind';
  assert (select count(*) from projects) = 1, 'deleting one project removed another';
end $$;
reset role;
select 'INTEGRATION TESTS PASSED' as result;
