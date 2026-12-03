-- Meta Ads layer (schema 0001-0011). Run on a FRESH scratch database from the project root:  psql -f tests/meta.test.sql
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
\i supabase/migrations/0011_meta_ads.sql
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
insert into products (id, user_id, project_id, name, sku, selling_price) values ('aaaa0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Ring', 'R1', 500);
-- a manual campaign with a manually typed day, to prove syncs never replace it
insert into campaigns (id, user_id, project_id, name) values ('cccc0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Manual campaign');
insert into daily_ad_metrics (user_id, project_id, metric_date, campaign_id, spend) values ((select auth.uid()), '11111111-0000-0000-0000-00000000000a', '2026-11-01', 'cccc0001-0000-0000-0000-000000000001', 100);
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');

-- ============ 1. server creates the integration; secrets and pending sessions are unreadable from the browser ============
reset role; set role service_role;
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id, config) values
  ('1a000000-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'meta_ads', 'Meta act_111', 'act_111', '{"currency":"PKR"}');
insert into meta_oauth_sessions (id, user_id, project_id, ciphertext, expires_at) values ('5e550000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'v1.x.y.z', now() + interval '15 minutes');
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare ok boolean; begin
  ok := false; begin perform count(*) from meta_oauth_sessions; exception when insufficient_privilege then ok := true; end; assert ok, 'browser could read pending Meta sign-ins';
  ok := false; begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'meta_ads', 'x', 'act_9'); exception when insufficient_privilege then ok := true; end; assert ok, 'browser created an integration';
  ok := false; begin perform sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[]'); exception when insufficient_privilege then ok := true; end; assert ok, 'browser ran the Meta sync function';
  assert (select count(*) from integrations where provider = 'meta_ads') = 1, 'owner should see own Meta integration';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from integrations) = 0, 'B can see A''s integration'; end $$;

-- ============ 2. sync: campaigns and daily rows ============
reset role; set role service_role;
do $$ declare r jsonb; begin
  r := sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1',
    '[{"external_id":"c1","name":"Rings - broad","objective":"OUTCOME_SALES","status":"active","budget_type":"CBO","daily_budget":"1500","start_date":"2026-10-01"},{"external_id":"c2","name":"Sets","status":"paused","budget_type":"ABO"}]',
    '[{"campaign_external_id":"c1","campaign_name":"Rings - broad","date":"2026-11-02","spend":"250.50","impressions":10000,"reach":8000,"link_clicks":200,"landing_page_views":150,"add_to_carts":20,"initiate_checkouts":10,"purchases":4,"attributed_value":"6000"},
      {"campaign_external_id":"c1","date":"2026-11-03","spend":300,"impressions":12000,"reach":9000,"link_clicks":260,"landing_page_views":180,"add_to_carts":25,"initiate_checkouts":12,"purchases":5,"attributed_value":7500},
      {"campaign_external_id":"c9","campaign_name":"Old archived","date":"2026-11-02","spend":50,"impressions":1,"reach":1,"link_clicks":0,"landing_page_views":0,"add_to_carts":0,"initiate_checkouts":0,"purchases":0,"attributed_value":0}]');
  assert (r->>'campaigns_inserted')::int = 3 and (r->>'metrics_inserted')::int = 3, 'first sync should insert 2 campaigns + 1 stub and 3 rows: ' || r::text;
  assert (select status from campaigns where external_id = 'c9') = 'completed', 'stub campaign for an unlisted campaign should be completed';
  assert (select budget_type from campaigns where external_id = 'c1') = 'CBO' and (select daily_budget from campaigns where external_id = 'c1') = 1500, 'campaign fields';
  assert (select count(*) from daily_ad_metrics where source = 'meta' and integration_id = '1a000000-0000-0000-0000-0000000000a1') = 3, 'rows tagged as meta';
  -- idempotent + restatement: same page again with a changed figure updates, never duplicates
  r := sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]',
    '[{"campaign_external_id":"c1","date":"2026-11-02","spend":260,"impressions":10000,"reach":8000,"link_clicks":200,"landing_page_views":150,"add_to_carts":20,"initiate_checkouts":10,"purchases":5,"attributed_value":7000}]');
  assert (r->>'metrics_updated')::int = 1 and (r->>'metrics_inserted')::int = 0, 'restated day should update: ' || r::text;
  assert (select spend from daily_ad_metrics where external_id = 'c1' and metric_date = '2026-11-02') = 260, 'restated spend stored';
  assert (select count(*) from daily_ad_metrics where source = 'meta') = 3, 'no duplicates';
end $$;

-- user-owned fields survive a re-sync; a manually typed day is never replaced
update daily_ad_metrics set refunds = 40, cancelled_orders = 1, rto_orders = 2 where external_id = 'c1' and metric_date = '2026-11-03';
do $$ declare r jsonb; begin
  r := sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[{"campaign_external_id":"c1","date":"2026-11-03","spend":310,"impressions":1,"reach":1,"link_clicks":1,"landing_page_views":1,"add_to_carts":1,"initiate_checkouts":1,"purchases":6,"attributed_value":9000}]');
  assert (select refunds from daily_ad_metrics where external_id = 'c1' and metric_date = '2026-11-03') = 40 and (select rto_orders from daily_ad_metrics where external_id = 'c1' and metric_date = '2026-11-03') = 2, 'a sync overwrote the user''s refund/RTO counts';
  assert (select spend from daily_ad_metrics where external_id = 'c1' and metric_date = '2026-11-03') = 310, 'spend should update';
end $$;
-- bad rows are reported, not fatal
do $$ declare r jsonb; begin
  r := sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[{"campaign_external_id":"c1","date":"not-a-date","spend":1},{"campaign_external_id":"c1","date":"2026-11-04","spend":-5,"impressions":0,"reach":0,"link_clicks":0,"landing_page_views":0,"add_to_carts":0,"initiate_checkouts":0,"purchases":0,"attributed_value":0},{"campaign_external_id":"c1","date":"2026-11-05","spend":20,"impressions":1,"reach":1,"link_clicks":1,"landing_page_views":0,"add_to_carts":0,"initiate_checkouts":0,"purchases":0,"attributed_value":0}]');
  assert jsonb_array_length(r->'failed') = 2 and (r->>'metrics_inserted')::int = 1, 'two bad rows reported, one good row kept: ' || r::text;
end $$;
-- a manual row for the same campaign and day wins (an imported campaign may receive manual rows only on days Meta has none, enforced by the unique index)
do $$ declare r jsonb; begin
  update daily_ad_metrics set campaign_id = campaign_id where false;
  insert into campaigns (user_id, project_id, name, source, integration_id, external_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'c3', 'meta', '1a000000-0000-0000-0000-0000000000a1', 'c3');
  insert into daily_ad_metrics (user_id, project_id, metric_date, campaign_id, spend) select 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '2026-11-06', id, 77 from campaigns where external_id = 'c3';
  r := sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[{"campaign_external_id":"c3","date":"2026-11-06","spend":5,"impressions":1,"reach":1,"link_clicks":1,"landing_page_views":0,"add_to_carts":0,"initiate_checkouts":0,"purchases":0,"attributed_value":0}]');
  assert (r->>'metrics_skipped_manual')::int = 1 and (select spend from daily_ad_metrics where campaign_id = (select id from campaigns where external_id = 'c3')) = 77, 'manual row must win: ' || r::text;
end $$;
do $$ declare ok boolean; begin
  ok := false; begin perform sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', null, null); exception when others then ok := true; end;   -- null payloads are tolerated (no error)
  assert not ok, 'null payload should be tolerated';
  ok := false; begin perform sync_upsert_meta(gen_random_uuid(), '[]', '[]'); exception when sqlstate 'P0002' then ok := true; end; assert ok, 'unknown integration';
end $$;

-- ============ 3. what the owner may and may not change on imported data ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare ok boolean; begin
  ok := false; begin update campaigns set name = 'renamed' where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'imported campaign was renamed';
  ok := false; begin update campaigns set status = 'paused' where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'imported campaign status edited';
  ok := false; begin delete from campaigns where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'imported campaign deleted';
  ok := false; begin update daily_ad_metrics set spend = 1 where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'imported spend edited';
  ok := false; begin delete from daily_ad_metrics where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'imported metrics deleted';
  ok := false; begin insert into campaigns (user_id, project_id, name, source, external_id) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'fake', 'meta', 'zz'); exception when sqlstate '42501' then ok := true; end; assert ok, 'user created a fake imported campaign';
  ok := false; begin update campaigns set source = 'manual' where external_id = 'c1'; exception when sqlstate '42501' then ok := true; end; assert ok, 'user changed the origin of an imported campaign';
  -- allowed: product link and winner rules
  update campaigns set product_id = 'aaaa0001-0000-0000-0000-000000000001', winning_multiplier = 3, min_purchases = 5 where external_id = 'c1';
  assert (select count(*) from daily_ad_metrics where external_id = 'c1' and product_id = 'aaaa0001-0000-0000-0000-000000000001') = 3, 'linking a product should link its daily rows';
  update campaigns set product_id = null where external_id = 'c1';
  assert (select count(*) from daily_ad_metrics where external_id = 'c1' and product_id is not null) = 0, 'unlinking should clear the rows';
  -- manual campaigns stay fully editable
  update campaigns set name = 'Manual renamed' where id = 'cccc0001-0000-0000-0000-000000000001';
  delete from daily_ad_metrics where campaign_id = 'cccc0001-0000-0000-0000-000000000001';
  delete from campaigns where id = 'cccc0001-0000-0000-0000-000000000001';
end $$;
-- B cannot touch A's data
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from campaigns) = 0 and (select count(*) from daily_ad_metrics) = 0, 'B can see A''s campaigns'; end $$;

-- ============ 4. a product link made BEFORE the next sync is carried onto new rows ============
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
update campaigns set product_id = 'aaaa0001-0000-0000-0000-000000000001' where external_id = 'c1';
reset role; set role service_role;
do $$ begin
  perform sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[{"campaign_external_id":"c1","date":"2026-11-10","spend":9,"impressions":1,"reach":1,"link_clicks":1,"landing_page_views":0,"add_to_carts":0,"initiate_checkouts":0,"purchases":0,"attributed_value":0}]');
  assert (select product_id from daily_ad_metrics where external_id = 'c1' and metric_date = '2026-11-10') = 'aaaa0001-0000-0000-0000-000000000001', 'new rows should inherit the product link';
end $$;

-- ============ 5. disconnect keeps history; a disconnected integration cannot sync; project delete cascades ============
do $$ declare ok boolean; begin
  update integrations set status = 'disconnected' where id = '1a000000-0000-0000-0000-0000000000a1';
  assert (select count(*) from campaigns where source = 'meta') = 4 and (select count(*) from daily_ad_metrics where source = 'meta') = 5, 'disconnecting must keep imported history';
  ok := false; begin perform sync_upsert_meta('1a000000-0000-0000-0000-0000000000a1', '[]', '[]'); exception when sqlstate 'P0002' then ok := true; end; assert ok, 'disconnected integration synced';
  update integrations set status = 'connected' where id = '1a000000-0000-0000-0000-0000000000a1';
  -- a WooCommerce integration cannot use the Meta function and vice versa
  insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('1a000000-0000-0000-0000-0000000000b1', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'W', 'w.example');
  ok := false; begin perform sync_upsert_meta('1a000000-0000-0000-0000-0000000000b1', '[]', '[]'); exception when sqlstate 'P0002' then ok := true; end; assert ok, 'Meta sync ran for a WooCommerce integration';
  ok := false; begin perform sync_upsert_products('1a000000-0000-0000-0000-0000000000a1', '[]'); exception when sqlstate 'P0002' then ok := true; end; assert ok, 'Woo sync ran for a Meta integration';
  ok := false; begin insert into integrations (user_id, project_id, provider, display_name, external_account_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'tiktok', 'x', 'y'); exception when check_violation then ok := true; end; assert ok, 'unknown provider accepted';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
delete from projects where id = '11111111-0000-0000-0000-00000000000a';
reset role; set role service_role;
do $$ begin
  assert (select count(*) from campaigns) = 0 and (select count(*) from daily_ad_metrics) = 0 and (select count(*) from meta_oauth_sessions) = 0 and (select count(*) from integrations) = 0, 'deleting a project left Meta data behind';
  assert (select count(*) from projects) = 1, 'deleting one project removed another';
end $$;
reset role;
select 'META TESTS PASSED' as result;
