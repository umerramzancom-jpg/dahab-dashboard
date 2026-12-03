-- Multi-project layer (schema 0001-0008). Run on a scratch database from the project root:  psql -f tests/projects.test.sql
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
\set PA '''aaaaaaaa-0000-0000-0000-00000000000a'''
\set PB '''bbbbbbbb-0000-0000-0000-00000000000b'''

-- ===================== A creates two projects =====================
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, website_url, currency, timezone) values
  ('11111111-0000-0000-0000-000000000001', auth.uid(), 'Shop One', 'https://one.example', 'PKR', 'Asia/Karachi'),
  ('22222222-0000-0000-0000-000000000002', auth.uid(), 'Shop Two', null, 'USD', 'America/New_York');

do $$ declare n int; begin
  -- project field rules
  begin insert into projects (user_id, name, currency, timezone) values (auth.uid(), 'Bad tz', 'PKR', 'Mars/Phobos'); raise exception 'bad time zone allowed';
  exception when sqlstate '22023' then null; end;
  begin insert into projects (user_id, name, currency, timezone) values (auth.uid(), 'Bad cur', 'pkr', 'UTC'); raise exception 'lowercase currency allowed';
  exception when check_violation then null; end;
  begin insert into projects (user_id, name, currency, timezone, website_url) values (auth.uid(), 'Bad url', 'PKR', 'UTC', 'ftp://x.example'); raise exception 'ftp url allowed';
  exception when check_violation then null; end;
  begin insert into projects (user_id, name, currency, timezone) values (auth.uid(), '   shop one ', 'PKR', 'UTC'); raise exception 'duplicate name allowed';
  exception when unique_violation then null; end;
  begin insert into projects (user_id, name, currency, timezone) values (auth.uid(), '   ', 'PKR', 'UTC'); raise exception 'blank name allowed';
  exception when check_violation then null; end;
  -- logo path must live inside the project's own folder
  begin update projects set logo_path = 'somewhere/else.png' where id = '11111111-0000-0000-0000-000000000001'; raise exception 'foreign logo path allowed';
  exception when sqlstate '22023' then null; end;
  update projects set logo_path = auth.uid()::text || '/11111111-0000-0000-0000-000000000001/logo.png' where id = '11111111-0000-0000-0000-000000000001';
  assert (select count(*) from projects) = 2, 'only the 2 valid projects should exist';
end $$;

-- ===================== data in both projects =====================
insert into products (id, user_id, project_id, name, sku, selling_price) values
  ('aaaa0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-000000000001', 'P1 ring', 'SKU-1', 700),
  ('aaaa0002-0000-0000-0000-000000000002', auth.uid(), '22222222-0000-0000-0000-000000000002', 'P2 ring', 'SKU-1', 20);   -- same SKU, other project: allowed
insert into campaigns (id, user_id, project_id, name, product_id) values
  ('cccc0001-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-000000000001', 'C1', 'aaaa0001-0000-0000-0000-000000000001'),
  ('cccc0002-0000-0000-0000-000000000002', auth.uid(), '22222222-0000-0000-0000-000000000002', 'C2', 'aaaa0002-0000-0000-0000-000000000002');

do $$ declare pid uuid; begin
  -- uniqueness is per project
  begin insert into products (user_id, project_id, name, sku, selling_price) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'dup', 'SKU-1', 1); raise exception 'duplicate SKU within a project allowed';
  exception when unique_violation then null; end;

  -- children derive their project from the parent
  insert into ad_sets (id, user_id, campaign_id, name) values ('5e710001-0000-0000-0000-000000000001', auth.uid(), 'cccc0001-0000-0000-0000-000000000001', 'AS1');
  assert (select project_id from ad_sets where id = '5e710001-0000-0000-0000-000000000001') = '11111111-0000-0000-0000-000000000001', 'ad set did not inherit the project';
  insert into ads (id, user_id, ad_set_id, name) values ('ad000001-0000-0000-0000-000000000001', auth.uid(), '5e710001-0000-0000-0000-000000000001', 'AD1');
  assert (select project_id from ads) = '11111111-0000-0000-0000-000000000001', 'ad did not inherit the project';
  insert into product_costs (user_id, product_id, cost_key, basis, value) values (auth.uid(), 'aaaa0001-0000-0000-0000-000000000001', 'sourcing', 'fixed', 250);
  assert (select project_id from product_costs) = '11111111-0000-0000-0000-000000000001', 'cost did not inherit the project';
  insert into daily_ad_metrics (user_id, metric_date, campaign_id, ad_set_id, ad_id, spend)
    values (auth.uid(), '2026-11-01', 'cccc0001-0000-0000-0000-000000000001', '5e710001-0000-0000-0000-000000000001', 'ad000001-0000-0000-0000-000000000001', 100);
  assert (select project_id from daily_ad_metrics) = '11111111-0000-0000-0000-000000000001', 'metric row did not inherit the project';

  -- a row cannot claim a different project than its parent
  begin insert into ad_sets (user_id, project_id, campaign_id, name) values (auth.uid(), '22222222-0000-0000-0000-000000000002', 'cccc0001-0000-0000-0000-000000000001', 'x'); raise exception 'ad set in wrong project allowed';
  exception when sqlstate '23514' then null; end;
  -- cross-project references are rejected everywhere
  begin insert into campaigns (user_id, project_id, name, product_id) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'x', 'aaaa0002-0000-0000-0000-000000000002'); raise exception 'campaign using another project product allowed';
  exception when sqlstate '23514' then null; end;
  begin insert into budget_plans (user_id, project_id, name, ad_sets, ads_per_ad_set, daily_budget_per_ad_set, testing_days, product_id) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'x', 1, 1, 1, 1, 'aaaa0002-0000-0000-0000-000000000002'); raise exception 'budget plan with other-project product allowed';
  exception when sqlstate '23514' then null; end;
  begin insert into saved_reports (user_id, project_id, title, snapshot, campaign_id) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'x', '{}', 'cccc0002-0000-0000-0000-000000000002'); raise exception 'report with other-project campaign allowed';
  exception when sqlstate '23514' then null; end;
  begin insert into daily_ad_metrics (user_id, metric_date, campaign_id, ad_set_id, ad_id, product_id, spend) values (auth.uid(), '2026-11-02', 'cccc0001-0000-0000-0000-000000000001', '5e710001-0000-0000-0000-000000000001', 'ad000001-0000-0000-0000-000000000001', 'aaaa0002-0000-0000-0000-000000000002', 1); raise exception 'metrics with other-project product allowed';
  exception when sqlstate '23514' then null; end;

  -- rows cannot be moved between projects, in any table
  begin update products set project_id = '22222222-0000-0000-0000-000000000002' where id = 'aaaa0001-0000-0000-0000-000000000001'; raise exception 'product moved to another project';
  exception when sqlstate '23514' then null; end;
  begin update campaigns set project_id = '22222222-0000-0000-0000-000000000002' where id = 'cccc0001-0000-0000-0000-000000000001'; raise exception 'campaign moved to another project';
  exception when sqlstate '23514' then null; end;
  begin update ad_sets set campaign_id = 'cccc0002-0000-0000-0000-000000000002' where id = '5e710001-0000-0000-0000-000000000001'; raise exception 'ad set moved to another project campaign';
  exception when sqlstate '23514' then null; end;

  -- orders: project-scoped function, order refs unique per project
  pid := save_order('11111111-0000-0000-0000-000000000001', null, '{"order_ref":"O-1","order_date":"2026-11-01","status":"delivered","payment_status":"collected"}'::jsonb,
    '[{"product_id":"aaaa0001-0000-0000-0000-000000000001","product_name":"P1 ring","quantity":1,"unit_price":700,"unit_cost":250}]'::jsonb, '[{"type":"delivery","amount":150}]'::jsonb);
  perform save_order('22222222-0000-0000-0000-000000000002', null, '{"order_ref":"O-1","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":5}]'::jsonb, '[]'::jsonb);  -- same ref, other project: ok
  begin perform save_order('11111111-0000-0000-0000-000000000001', null, '{"order_ref":"O-1","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":5}]'::jsonb, '[]'::jsonb); raise exception 'duplicate order ref in a project allowed';
  exception when unique_violation then null; end;
  begin perform save_order('22222222-0000-0000-0000-000000000002', null, '{"order_ref":"O-2","order_date":"2026-11-01"}'::jsonb, '[{"product_id":"aaaa0001-0000-0000-0000-000000000001","product_name":"x","quantity":1,"unit_price":5}]'::jsonb, '[]'::jsonb); raise exception 'sold another project product';
  exception when sqlstate '23514' then null; end;
  begin perform save_order('22222222-0000-0000-0000-000000000002', pid, '{"order_ref":"O-1","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":5}]'::jsonb, '[]'::jsonb); raise exception 'edited an order through another project';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from order_items where project_id = '11111111-0000-0000-0000-000000000001') = 1, 'items should sit in project 1';
  assert (import_orders('11111111-0000-0000-0000-000000000001', '[{"order":{"order_ref":"O-1","order_date":"2026-11-02"},"items":[{"product_name":"x","quantity":1,"unit_price":1}],"costs":[]}]'::jsonb)->'skipped') = '["O-1"]'::jsonb, 'import should skip an existing ref in the same project';
  assert (import_orders('22222222-0000-0000-0000-000000000002', '[{"order":{"order_ref":"O-9","order_date":"2026-11-02"},"items":[{"product_name":"x","quantity":1,"unit_price":1}],"costs":[]}]'::jsonb)->>'inserted') = '1', 'import into project 2';

  -- sample data is per project
  perform seed_sample_data('11111111-0000-0000-0000-000000000001');
  perform seed_sample_data('22222222-0000-0000-0000-000000000002');   -- allowed: a different project
  begin perform seed_sample_data('11111111-0000-0000-0000-000000000001'); raise exception 'second seed in the same project allowed';
  exception when raise_exception then if sqlerrm = 'second seed in the same project allowed' then raise; end if; end;
  perform delete_sample_data('11111111-0000-0000-0000-000000000001');
  assert (select count(*) from products where is_sample and project_id = '11111111-0000-0000-0000-000000000001') = 0, 'project 1 samples not removed';
  assert (select count(*) from products where is_sample and project_id = '22222222-0000-0000-0000-000000000002') = 3, 'deleting project 1 samples touched project 2';
  assert (select count(*) from products where not is_sample) = 2, 'real products were affected';
  assert (select count(*) from orders where order_ref = 'O-1') = 2, 'real orders were affected';
  perform delete_sample_data('22222222-0000-0000-0000-000000000002');
end $$;

-- ===================== user B =====================
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('bbbb0000-0000-0000-0000-00000000b001', auth.uid(), 'Shop One', 'EUR', 'Europe/Berlin');   -- same name as A's: fine across users
do $$ declare blocked boolean; n int; begin
  assert (select count(*) from projects) = 1, 'B sees projects of A';
  foreach n in array array[1] loop null; end loop;
  assert (select count(*) from products) = 0 and (select count(*) from campaigns) = 0 and (select count(*) from orders) = 0 and (select count(*) from ads) = 0 and (select count(*) from daily_ad_metrics) = 0, 'B sees data of A';
  -- cannot write into A's project, in any table
  blocked := false; begin insert into products (user_id, project_id, name, selling_price) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'x', 1); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B inserted a product into A''s project';
  blocked := false; begin insert into campaigns (user_id, project_id, name) values (auth.uid(), '11111111-0000-0000-0000-000000000001', 'x'); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B inserted a campaign into A''s project';
  blocked := false; begin insert into products (user_id, project_id, name, selling_price) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-000000000001', 'x', 1); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B inserted a row as A';
  blocked := false; begin perform save_order('11111111-0000-0000-0000-000000000001', null, '{"order_ref":"B","order_date":"2026-11-01"}'::jsonb, '[{"product_name":"x","quantity":1,"unit_price":1}]'::jsonb, '[]'::jsonb); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B created an order in A''s project';
  blocked := false; begin perform seed_sample_data('11111111-0000-0000-0000-000000000001'); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B seeded sample data into A''s project';
  blocked := false; begin perform delete_sample_data('11111111-0000-0000-0000-000000000001'); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B ran delete_sample_data on A''s project';
  -- cannot touch A's projects
  update projects set name = 'hacked' where id = '11111111-0000-0000-0000-000000000001'; get diagnostics n = row_count; assert n = 0, 'B renamed A''s project';
  delete from projects where id = '11111111-0000-0000-0000-000000000001'; get diagnostics n = row_count; assert n = 0, 'B deleted A''s project';
  -- logo storage: own folder only
  insert into storage.objects (bucket_id, name) values ('project-logos', auth.uid()::text || '/bbbb0000-0000-0000-0000-00000000b001/logo.png');
  blocked := false; begin insert into storage.objects (bucket_id, name) values ('project-logos', 'aaaaaaaa-0000-0000-0000-00000000000a/11111111-0000-0000-0000-000000000001/evil.png'); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'B wrote into A''s logo folder';
  assert (select count(*) from storage.objects) = 1, 'B can list A''s logos';
end $$;

-- ===================== profile / plan protection =====================
reset role; set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; n int; begin
  blocked := false; begin update profiles set plan = 'business' where id = auth.uid(); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'user upgraded their own plan';
  update profiles set full_name = 'A renamed', business_name = 'Biz' where id = auth.uid(); get diagnostics n = row_count; assert n = 1, 'user cannot edit their own profile';
  delete from profiles where id = auth.uid(); get diagnostics n = row_count; assert n = 0, 'user deleted their own profile row';
  blocked := false; begin insert into profiles (id, full_name, email, plan) values (gen_random_uuid(), 'x', 'x', 'business'); exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'user inserted a profile row';
  assert (select count(*) from plan_limits) = 3, 'plan limits not readable';
  blocked := false; begin update plan_limits set max_projects = 9999; exception when insufficient_privilege then blocked := true; end;
  assert blocked or (select max_projects from plan_limits where plan = 'free') = 5, 'user changed plan limits';
end $$;

-- ===================== plan limit =====================
do $$ declare i int; begin
  for i in 1..3 loop insert into projects (user_id, name, currency, timezone) values (auth.uid(), 'Filler ' || i, 'PKR', 'UTC'); end loop;   -- now 5 = free limit
  begin insert into projects (user_id, name, currency, timezone) values (auth.uid(), 'Sixth', 'PKR', 'UTC'); raise exception 'plan limit not enforced';
  exception when sqlstate '53400' then null; end;
end $$;
reset role;
update profiles set plan = 'pro' where id = 'aaaaaaaa-0000-0000-0000-00000000000a';        -- an administrator upgrades the plan
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (user_id, name, currency, timezone) values (auth.uid(), 'Sixth', 'PKR', 'UTC');

-- ===================== logo storage and cascade =====================
do $$ declare n int; begin
  insert into storage.objects (bucket_id, name) values ('project-logos', auth.uid()::text || '/11111111-0000-0000-0000-000000000001/logo.png');
  assert (select count(*) from storage.objects) = 1, 'A sees B''s logos or lost its own';
  -- deleting a project removes all its data; the other project is untouched
  delete from projects where id = '22222222-0000-0000-0000-000000000002';
  assert (select count(*) from products where project_id = '22222222-0000-0000-0000-000000000002') = 0 and (select count(*) from campaigns where project_id = '22222222-0000-0000-0000-000000000002') = 0
     and (select count(*) from orders where project_id = '22222222-0000-0000-0000-000000000002') = 0, 'deleting a project left data behind';
  assert (select count(*) from products where project_id = '11111111-0000-0000-0000-000000000001') = 1 and (select count(*) from orders where project_id = '11111111-0000-0000-0000-000000000001') = 1
     and (select count(*) from ads) = 1 and (select count(*) from daily_ad_metrics) = 1, 'deleting project 2 damaged project 1';
end $$;
reset role;
select 'PROJECT TESTS PASSED' as result;
