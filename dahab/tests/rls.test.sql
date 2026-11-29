-- Run against a scratch DB. Locally uses a stub of Supabase's auth schema; on real Supabase skip the STUB block.
\set ON_ERROR_STOP on
-- ===== STUB (local only) =====
create schema auth;
create table auth.users(id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
do $$ begin if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; end $$;
grant usage on schema auth to authenticated;
-- ===== migrations =====
\i supabase/migrations/0001_schema.sql
\i supabase/migrations/0002_ownership_integrity.sql
\i supabase/migrations/0003_save_product_costs.sql
\i supabase/migrations/0004_campaign_integrity.sql
\i supabase/migrations/0005_orders_rpc.sql
\i supabase/migrations/0006_sample_data.sql
grant usage on schema public to authenticated;
create table test_ids(name text primary key, id uuid);
grant all on all tables in schema public to authenticated;

insert into auth.users(id,email,raw_user_meta_data) values
 ('aaaaaaaa-0000-0000-0000-000000000001','a@x.com','{"full_name":"User A"}'),
 ('bbbbbbbb-0000-0000-0000-000000000002','b@x.com','{"full_name":"User B"}');

do $$ begin
  assert (select count(*) from profiles) = 2, 'signup trigger should create 2 profiles';
end $$;

-- ===== user A creates a full chain =====
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into products(id,user_id,name,selling_price) values ('11111111-0000-0000-0000-000000000001', auth.uid(), 'Earrings', 700);
insert into product_costs(user_id,product_id,cost_key,basis,value) values (auth.uid(),'11111111-0000-0000-0000-000000000001','sourcing','fixed',250);
insert into campaigns(id,user_id,product_id,name) values ('22222222-0000-0000-0000-000000000001', auth.uid(),'11111111-0000-0000-0000-000000000001','Test');
insert into ad_sets(id,user_id,campaign_id,name) values ('33333333-0000-0000-0000-000000000001', auth.uid(),'22222222-0000-0000-0000-000000000001','AS1');
insert into ads(id,user_id,ad_set_id,name) values ('44444444-0000-0000-0000-000000000001', auth.uid(),'33333333-0000-0000-0000-000000000001','Ad1');
insert into ad_sets(id,user_id,campaign_id,name) values ('33333333-0000-0000-0000-000000000002', auth.uid(),'22222222-0000-0000-0000-000000000001','AS2');
insert into daily_ad_metrics(user_id,metric_date,campaign_id,ad_set_id,ad_id,spend,purchases,attributed_value)
  values (auth.uid(),'2026-11-01','22222222-0000-0000-0000-000000000001','33333333-0000-0000-0000-000000000001','44444444-0000-0000-0000-000000000001',100,2,900);
do $$ begin
  -- same ad, same day twice
  begin
    insert into daily_ad_metrics(user_id,metric_date,campaign_id,ad_set_id,ad_id,spend)
      values (auth.uid(),'2026-11-01','22222222-0000-0000-0000-000000000001','33333333-0000-0000-0000-000000000001','44444444-0000-0000-0000-000000000001',5);
    raise exception 'duplicate entity-day allowed';
  exception when unique_violation then null; end;
  -- ad claimed under the wrong ad set
  begin
    insert into daily_ad_metrics(user_id,metric_date,campaign_id,ad_set_id,ad_id,spend)
      values (auth.uid(),'2026-11-02','22222222-0000-0000-0000-000000000001','33333333-0000-0000-0000-000000000002','44444444-0000-0000-0000-000000000001',5);
    raise exception 'hierarchy mismatch allowed';
  exception when raise_exception then if sqlerrm = 'hierarchy mismatch allowed' then raise; end if; end;
  -- ad without its ad set
  begin
    insert into daily_ad_metrics(user_id,metric_date,campaign_id,ad_id,spend)
      values (auth.uid(),'2026-11-03','22222222-0000-0000-0000-000000000001','44444444-0000-0000-0000-000000000001',5);
    raise exception 'missing ad set allowed';
  exception when raise_exception then if sqlerrm = 'missing ad set allowed' then raise; end if; end;
  -- campaign-level and ad-level rows for the same day are different entities: allowed
  insert into daily_ad_metrics(user_id,metric_date,campaign_id,spend) values (auth.uid(),'2026-11-01','22222222-0000-0000-0000-000000000001',100);
  -- end before start
  begin
    update campaigns set start_date='2026-12-01', end_date='2026-11-01';
    raise exception 'bad date range allowed';
  exception when check_violation then null; end;
end $$;

-- replace_product_costs: replaces only the listed keys, leaves others alone
select replace_product_costs('11111111-0000-0000-0000-000000000001', array['sourcing','packaging'],
  '[{"key":"sourcing","basis":"fixed","value":300},{"key":"packaging","basis":"pct_selling_price","value":2}]'::jsonb);
select replace_product_costs('11111111-0000-0000-0000-000000000001', array['rent'], '[{"key":"rent","basis":"fixed","value":5}]'::jsonb);
do $$ begin
  assert (select count(*) from product_costs) = 3, 'expected sourcing, packaging, rent';
  assert (select value from product_costs where cost_key='sourcing') = 300, 'sourcing not replaced';
  -- key outside the replaced set is refused
  begin
    perform replace_product_costs('11111111-0000-0000-0000-000000000001', array['rent'], '[{"key":"other","basis":"fixed","value":1}]'::jsonb);
    raise exception 'out-of-scope key was allowed';
  exception when raise_exception then
    if sqlerrm like 'out-of-scope%' then raise; end if;
  end;
  assert (select count(*) from product_costs where cost_key='rent') = 1, 'failed call changed data';
end $$;

-- duplicate cost type for same product must fail
do $$ begin
  begin
    insert into product_costs(user_id,product_id,cost_key,basis,value) values (auth.uid(),'11111111-0000-0000-0000-000000000001','sourcing','fixed',1);
    raise exception 'duplicate cost was allowed';
  exception when unique_violation then null; end;
end $$;

-- ===== orders RPC (user A) =====
insert into test_ids select 'o1', save_order(null,
  '{"order_ref":"O-1","order_date":"2026-11-01","status":"delivered","payment_status":"collected","discount":50,"shipping_charged":100,"campaign_id":"22222222-0000-0000-0000-000000000001"}'::jsonb,
  '[{"product_id":"11111111-0000-0000-0000-000000000001","product_name":"Earrings","quantity":2,"unit_price":700,"unit_cost":264},{"product_name":"Custom","quantity":1,"unit_price":300,"unit_cost":100}]'::jsonb,
  '[{"type":"delivery","amount":180},{"type":"rto","amount":0}]'::jsonb);
do $$ begin
  assert (select count(*) from orders) = 1 and (select count(*) from order_items) = 2, 'order/items not saved';
  assert (select count(*) from order_costs) = 1, 'zero-amount cost should be skipped';
end $$;
-- edit replaces items and costs
select save_order((select id from test_ids where name='o1'),
  '{"order_ref":"O-1","order_date":"2026-11-01","status":"returned","payment_status":"refunded"}'::jsonb,
  '[{"product_name":"Custom","quantity":3,"unit_price":300,"unit_cost":100}]'::jsonb,
  '[{"type":"delivery","amount":200},{"type":"return_shipping","amount":150}]'::jsonb);
do $$ declare ok boolean; begin
  assert (select count(*) from order_items) = 1 and (select quantity from order_items) = 3, 'items not replaced';
  assert (select count(*) from order_costs) = 2, 'costs not replaced';
  assert (select status from orders) = 'returned', 'status not updated';
  -- duplicate order_ref
  begin perform save_order(null, '{"order_ref":"O-1","order_date":"2026-11-02"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb); raise exception 'dup ref allowed';
  exception when unique_violation then null; end;
  -- no items
  begin perform save_order(null, '{"order_ref":"O-9","order_date":"2026-11-02"}'::jsonb, '[]'::jsonb, '[]'::jsonb); raise exception 'empty order allowed';
  exception when raise_exception then if sqlerrm = 'empty order allowed' then raise; end if; end;
  -- duplicate cost type in one order
  begin perform save_order(null, '{"order_ref":"O-8","order_date":"2026-11-02"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[{"type":"delivery","amount":1},{"type":"delivery","amount":2}]'::jsonb); raise exception 'dup cost type allowed';
  exception when unique_violation then null; end;
  assert (select count(*) from orders) = 1, 'failed saves left rows behind';
end $$;
-- import: skips existing ref, inserts new one
do $$ declare r jsonb; begin
  r := import_orders('[{"order":{"order_ref":"O-1","order_date":"2026-11-03"},"items":[{"product_name":"x","quantity":1,"unit_price":1}],"costs":[]},
                       {"order":{"order_ref":"O-2","order_date":"2026-11-03","status":"delivered","payment_status":"collected"},"items":[{"product_name":"y","quantity":2,"unit_price":50}],"costs":[{"type":"delivery","amount":10}]}]'::jsonb);
  assert (r->>'inserted')::int = 1 and r->'skipped' = '["O-1"]'::jsonb, 'import result wrong: ' || r::text;
  -- one bad row rolls back the whole batch
  begin
    perform import_orders('[{"order":{"order_ref":"O-3","order_date":"2026-11-03"},"items":[{"product_name":"z","quantity":1,"unit_price":1}],"costs":[]},
                            {"order":{"order_ref":"O-4","order_date":"2026-11-03","status":"bogus"},"items":[{"product_name":"z","quantity":1,"unit_price":1}],"costs":[]}]'::jsonb);
    raise exception 'bad batch allowed';
  exception when check_violation then null; end;
  assert (select count(*) from orders where order_ref in ('O-3','O-4')) = 0, 'batch was not atomic';
  assert (select count(*) from orders) = 2;
end $$;

-- ===== user B tries to see / touch / attach to A's data =====
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare n int; blocked boolean;
begin
  select count(*) into n from products;      assert n = 0, 'B can see A products';
  select count(*) into n from product_costs; assert n = 0, 'B can see A costs';
  select count(*) into n from campaigns;     assert n = 0, 'B can see A campaigns';
  select count(*) into n from ads;           assert n = 0, 'B can see A ads';
  select count(*) into n from profiles;      assert n = 1, 'B should see only own profile';

  update products set name = 'hacked'; get diagnostics n = row_count; assert n = 0, 'B updated A product';
  delete from products;                get diagnostics n = row_count; assert n = 0, 'B deleted A product';

  -- insert claiming A's user_id: RLS with-check
  blocked := false;
  begin insert into products(user_id,name,selling_price) values ('aaaaaaaa-0000-0000-0000-000000000001','x',1);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B inserted a row as A';

  -- insert own row pointing at A's campaign: ownership trigger
  blocked := false;
  begin insert into ad_sets(user_id,campaign_id,name) values (auth.uid(),'22222222-0000-0000-0000-000000000001','steal');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B attached an ad set to A campaign';

  blocked := false;
  begin insert into budget_plans(user_id,product_id,name,ad_sets,ads_per_ad_set,daily_budget_per_ad_set,testing_days)
        values (auth.uid(),'11111111-0000-0000-0000-000000000001','p',1,1,1,1);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B attached a budget plan to A product';

  blocked := false;
  begin perform replace_product_costs('11111111-0000-0000-0000-000000000001', array['sourcing'], '[{"key":"sourcing","basis":"fixed","value":1}]'::jsonb);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B replaced costs on A product';

  assert (select count(*) from daily_ad_metrics) = 0, 'B can see A metrics';
  blocked := false;
  begin
    insert into daily_ad_metrics(user_id,metric_date,campaign_id,ad_set_id,ad_id,spend)
      values (auth.uid(),'2026-11-05','22222222-0000-0000-0000-000000000001','33333333-0000-0000-0000-000000000001','44444444-0000-0000-0000-000000000001',1);
  exception when insufficient_privilege or raise_exception then blocked := true; end;
  assert blocked, 'B wrote metrics against A ad';

  assert (select count(*) from orders) = 0 and (select count(*) from order_items) = 0 and (select count(*) from order_costs) = 0, 'B can see A orders';
  blocked := false;
  begin perform save_order((select id from test_ids where name='o1'), '{"order_ref":"O-1","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B edited A order';
  blocked := false;
  begin perform save_order(null, '{"order_ref":"B-1","order_date":"2026-11-01"}'::jsonb, '[{"product_id":"11111111-0000-0000-0000-000000000001","product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B attached an order item to A product';
  blocked := false;
  begin perform save_order(null, '{"order_ref":"B-2","order_date":"2026-11-01","campaign_id":"22222222-0000-0000-0000-000000000001"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B attached an order to A campaign';
  -- B can reuse A's order_ref: uniqueness is per user
  perform save_order(null, '{"order_ref":"O-1","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb);
end $$;

-- ===== A still intact =====
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  assert (select name from products) = 'Earrings', 'A product was modified';
  assert (select value from product_costs where cost_key='sourcing') = 300, 'A costs were modified';
  assert (select count(*) from ads) = 1;
  assert (select count(*) from orders) = 2 and (select status from orders where order_ref='O-1') = 'returned', 'A orders were modified';
end $$;
-- ===== sample data: load, isolate, delete without touching real data =====
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select seed_sample_data();
do $$ declare ok boolean; begin
  assert (select count(*) from products) = 4 and (select count(*) from products where is_sample) = 3, 'sample products';
  assert (select count(*) from orders where is_sample) = 24 and (select count(*) from orders) = 26, 'sample orders';
  assert (select count(*) from campaigns where is_sample) = 1 and (select count(*) from ad_sets) = 4 and (select count(*) from ads) = 5, 'sample campaign tree';
  assert (select count(*) from daily_ad_metrics where is_sample) = 28, 'sample metrics';
  assert (select count(distinct status) from orders where is_sample) = 5, 'sample orders should cover delivered, rto, returned, cancelled, pending';
  assert (select count(*) from product_costs) = 19, 'sample product costs (16) + real (3)';
  begin perform seed_sample_data(); raise exception 'second seed allowed';
  exception when raise_exception then if sqlerrm = 'second seed allowed' then raise; end if; end;
  assert (select count(*) from orders where is_sample) = 24, 'failed second seed changed data';
end $$;
-- B has none of A's samples and can load its own; B deleting its samples leaves A's alone
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin assert (select count(*) from products where is_sample) = 0, 'B sees A samples'; end $$;
select seed_sample_data();
select delete_sample_data();
do $$ begin assert (select count(*) from products) = 0 and (select count(*) from orders where order_ref like 'SAMPLE-%') = 0, 'B delete left rows'; end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin assert (select count(*) from orders where is_sample) = 24, 'B deleted A samples'; end $$;
-- A real order referencing a sample product + a real order tagged to the sample campaign must survive the delete
select save_order(null, jsonb_build_object('order_ref','REAL-1','order_date','2026-11-04','status','delivered','payment_status','collected',
   'campaign_id',(select id from campaigns where is_sample)),
   jsonb_build_array(jsonb_build_object('product_id',(select id from products where sku='SAMPLE-700'),'product_name','Pendant (real sale)','quantity',1,'unit_price',700,'unit_cost',245)), '[]'::jsonb);
select delete_sample_data();
do $$ begin
  assert (select count(*) from products) = 1 and (select name from products) = 'Earrings', 'real product lost';
  assert (select count(*) from campaigns) = 1 and (select count(*) from ad_sets) = 2 and (select count(*) from ads) = 1, 'real campaign tree lost';
  assert (select count(*) from daily_ad_metrics) = 2, 'real metrics lost';
  assert (select count(*) from orders) = 3 and (select count(*) from orders where is_sample) = 0, 'real orders lost';
  assert (select campaign_id is null and (select product_id from order_items where order_id = o.id) is null from orders o where order_ref = 'REAL-1'), 'real order not detached cleanly';
  assert (select count(*) from product_costs) = 3, 'real product costs lost';
end $$;
reset role;
select 'RLS + integrity tests passed' as result;
