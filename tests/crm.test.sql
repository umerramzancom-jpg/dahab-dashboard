-- CRM foundation (schema 0001-0012): identity resolution, idempotency, consent log, tenant isolation. Run on a scratch database:  psql -f tests/crm.test.sql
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
\i supabase/migrations/0012_customers.sql
\i supabase/migrations/0013_segments.sql
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-0000000000a2', auth.uid(), 'Shop A2', 'PKR', 'Asia/Karachi');
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');
reset role;

-- server side: a store per project and some imported orders
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values
  ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'a.example'),
  ('c0000000-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-0000000000a2', 'woocommerce', 'Shop A2 store', 'a2.example'),
  ('c0000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'woocommerce', 'Shop B store', 'b.example');
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id)
select ('d0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#' || n, ('2026-11-0' || n)::date, 'delivered', 'collected', 'woocommerce',
       'c0000000-0000-0000-0000-00000000000a', 'w' || n from generate_series(1, 7) n;
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id) values
  ('d0000000-0000-0000-0000-0000000000b1', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', '#1', '2026-11-01', 'delivered', 'collected', 'woocommerce', 'c0000000-0000-0000-0000-00000000000b', 'w1');
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id) values
  ('d0000000-0000-0000-0000-0000000000a9', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-0000000000a2', '#1', '2026-11-01', 'delivered', 'collected', 'woocommerce', 'c0000000-0000-0000-0000-0000000000a2', 'w1');

-- ============ 1. identity resolution ============
create temp table rows1 as select * from (values
  ('w1', '5', 'Ayesha Khan', 'Ayesha@Mail.com', 'ayesha@mail.com', '0300 1234567', '+923001234567'),
  ('w2', '',  'Ayesha K',    'AYESHA@mail.com', 'ayesha@mail.com', '',             ''),               -- guest, same email: same person
  ('w3', '',  'Someone Else','other@mail.com',  'other@mail.com',  '0300-1234567', '+923001234567'),  -- same phone, different email: NOT the same person
  ('w4', '',  'Ayesha',      '',                '',                '03001234567',  '+923001234567'),  -- phone only: joins the phone's owner
  ('w5', '',  '',            '',                '',                '',             ''),               -- no identity: stays unlinked
  ('w6', '5', 'Ayesha Khan', 'new@mail.com',    'new@mail.com',    '',             ''),               -- registered account wins over a new email
  ('w7', '',  'Zed',         'zed@mail.com',    'zed@mail.com',    '',             '')
) t(oid, woo, name, email, en, phone, pn);
create or replace function run_link(p_integration uuid) returns jsonb language sql as $$
  select crm_link_orders(p_integration, (select jsonb_agg(jsonb_build_object('order_external_id', oid, 'woo_customer_id', woo, 'name', name, 'email', email, 'email_normalized', en,
    'phone', phone, 'phone_normalized', pn, 'city', 'Lahore', 'country', 'pk', 'billing', jsonb_build_object('city', 'Lahore'))) from rows1));
$$;
do $$ declare r jsonb; c1 uuid; c3 uuid; begin
  r := run_link('c0000000-0000-0000-0000-00000000000a');
  assert (r->>'skipped')::int = 1, 'the order with no identity is skipped: ' || r;
  assert (r->>'ambiguous')::int = 1, 'phone shared with a different email is flagged: ' || r;
  assert jsonb_array_length(r->'failed') = 0, 'no failures: ' || r;
  select customer_id into c1 from orders where external_id = 'w1' and integration_id = 'c0000000-0000-0000-0000-00000000000a';
  assert c1 is not null, 'order 1 linked';
  assert (select customer_id from orders where external_id = 'w2' and integration_id = 'c0000000-0000-0000-0000-00000000000a') = c1, 'same email (any case) = same customer';
  select customer_id into c3 from orders where external_id = 'w3' and integration_id = 'c0000000-0000-0000-0000-00000000000a';
  assert c3 <> c1, 'same phone but a different email is a different person';
  assert (select customer_id from orders where external_id = 'w4' and integration_id = 'c0000000-0000-0000-0000-00000000000a') = c1, 'phone-only order joins the phone owner';
  assert (select customer_id from orders where external_id = 'w5' and integration_id = 'c0000000-0000-0000-0000-00000000000a') is null, 'no identity: not linked';
  assert (select customer_id from orders where external_id = 'w6' and integration_id = 'c0000000-0000-0000-0000-00000000000a') = c1, 'registered account id is the strongest key';
  assert (select count(*) from customers) = 3, 'three people: Ayesha, other@, zed@ (got ' || (select count(*) from customers) || ')';
  assert (select count(*) from customer_identities where customer_id = c1 and kind = 'email') = 2, 'the new email was added to the same person';
  assert (select name from customers where id = c1) = 'Ayesha Khan', 'first name kept';
  assert (select country from customers where id = c1) = 'PK', 'country upper-cased';
  -- idempotent: the same rows again change nothing
  r := run_link('c0000000-0000-0000-0000-00000000000a');
  assert (r->>'created')::int = 0, 're-running creates nobody';
  assert (select count(*) from customers) = 3 and (select count(*) from customer_identities) = (select count(*) from customer_identities), 'still three customers';
end $$;

-- a disconnected or foreign integration is refused
do $$ declare blocked boolean := false; begin
  begin perform crm_link_orders('99999999-0000-0000-0000-000000000000', '[]'::jsonb); exception when others then blocked := true; end;
  assert blocked, 'unknown integration must be refused';
end $$;

-- the same email in ANOTHER store of the same project owner stays a separate customer (customers are isolated per store)
insert into rows1 select 'w1', '', 'Ayesha Khan', 'ayesha@mail.com', 'ayesha@mail.com', '', '' where false;
do $$ declare r jsonb; begin
  r := crm_link_orders('c0000000-0000-0000-0000-0000000000a2', '[{"order_external_id":"w1","name":"Ayesha","email":"ayesha@mail.com","email_normalized":"ayesha@mail.com"}]'::jsonb);
  assert (r->>'created')::int = 1, 'another store gets its own customer record';
  assert (select count(distinct customer_id) from orders where customer_id is not null and project_id = '11111111-0000-0000-0000-00000000000a') = 3;
  assert (select project_id from customers where id = (select customer_id from orders where id = 'd0000000-0000-0000-0000-0000000000a9')) = '11111111-0000-0000-0000-0000000000a2', 'customer belongs to the order''s project';
end $$;

-- ============ 2. owner permissions, consent log ============
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare c uuid; blocked boolean; n int; begin
  select id into c from customers where email_normalized = 'ayesha@mail.com' and project_id = '11111111-0000-0000-0000-00000000000a';
  assert c is not null, 'owner can read own customers';
  assert (select consent from (select email_marketing_consent consent from customers where id = c) s) = 'unknown', 'imported customers start with unknown consent (= no promotions)';
  update customers set tags = array['vip'], notes = 'asked for gift wrap' where id = c;
  assert (select tags[1] from customers where id = c) = 'vip', 'owner can tag';
  update customers set email_marketing_consent = 'subscribed', email_consent_source = 'owner:manual' where id = c;
  assert (select email_consent_at from customers where id = c) is not null, 'consent time is stamped by the database';
  update customers set email_marketing_consent = 'unsubscribed' where id = c;
  select count(*) into n from consent_events where customer_id = c and channel = 'email';
  assert n = 2, 'both consent changes are logged, got ' || n;
  blocked := false; begin update customers set email = 'hacker@x.test' where id = c; exception when others then blocked := true; end; assert blocked, 'imported identity fields are read-only';
  blocked := false; begin update customers set project_id = '11111111-0000-0000-0000-0000000000a2' where id = c; exception when others then blocked := true; end; assert blocked, 'cannot move to another project';
  blocked := false; begin delete from customers where id = c; exception when others then blocked := true; end; assert blocked, 'a store customer cannot be hard-deleted';
  update customers set deleted_at = now() where id = c; assert (select deleted_at from customers where id = c) is not null, 'can archive';
  blocked := false; begin insert into customers (user_id, project_id, source, name) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'fake'); exception when others then blocked := true; end; assert blocked, 'cannot fabricate store customers';
  blocked := false; begin update orders set customer_id = null where external_id = 'w1' and project_id = '11111111-0000-0000-0000-00000000000a'; exception when others then blocked := true; end; assert blocked, 'cannot re-point an imported order';
  -- a manual customer is fully the owner's
  insert into customers (id, user_id, project_id, source, name, phone_normalized) values ('e0000000-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', 'manual', 'Walk-in', '+923331234567');
  update customers set name = 'Walk-in 2' where id = 'e0000000-0000-0000-0000-000000000001';
  blocked := false; begin insert into customers (user_id, project_id, source, name, phone_normalized) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'manual', 'x', 'not a phone'); exception when others then blocked := true; end; assert blocked, 'bad phone format rejected';
  delete from customers where id = 'e0000000-0000-0000-0000-000000000001';
  -- a customer from another project cannot be attached to an order here
  blocked := false; begin insert into customers (id, user_id, project_id, source, name) values ('e0000000-0000-0000-0000-000000000002', auth.uid(), '11111111-0000-0000-0000-0000000000a2', 'manual', 'other project');
    insert into orders (user_id, project_id, order_ref, order_date, customer_id) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'M1', '2026-11-01', 'e0000000-0000-0000-0000-000000000002'); exception when others then blocked := true; end;
  assert blocked, 'order cannot point at a customer of another project';
  blocked := false; begin perform crm_link_orders('c0000000-0000-0000-0000-00000000000a', '[]'::jsonb); exception when others then blocked := true; end; assert blocked, 'browser roles cannot call the linking function';
  blocked := false; begin insert into customer_identities (user_id, project_id, customer_id, kind, value) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', c, 'email', 'x@x'); exception when others then blocked := true; end; assert blocked, 'identities are server-written';
  blocked := false; begin insert into consent_events (user_id, project_id, customer_id, channel, status) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', c, 'email', 'subscribed'); exception when others then blocked := true; end; assert blocked, 'consent log cannot be forged';
end $$;

-- ============ 3. tenant isolation ============
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ declare blocked boolean; begin
  assert (select count(*) from customers) = 0, 'B sees none of A''s customers';
  assert (select count(*) from customer_identities) = 0 and (select count(*) from consent_events) = 0, 'B sees none of A''s identities or consent log';
  blocked := false; begin insert into customers (user_id, project_id, source, name) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'manual', 'intruder'); exception when others then blocked := true; end; assert blocked, 'B cannot add customers to A''s project';
  update customers set tags = array['hack']; assert (select count(*) from customers where tags = array['hack']) = 0, 'B updates nothing';
end $$;
-- ============ 4. custom segments ============
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  insert into customer_segments (id, user_id, project_id, name, match, rules) values ('f0000000-0000-0000-0000-000000000001', auth.uid(), '11111111-0000-0000-0000-00000000000a', ' Big spenders ', 'all', '[{"field":"total_spend","op":"gte","value":10000}]');
  assert (select name from customer_segments where id = 'f0000000-0000-0000-0000-000000000001') = 'Big spenders', 'name is trimmed';
  blocked := false; begin insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'big SPENDERS', '[{"a":1}]'); exception when others then blocked := true; end; assert blocked, 'duplicate names (any case) rejected';
  blocked := false; begin insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Empty', '[]'); exception when others then blocked := true; end; assert blocked, 'a segment needs at least one rule';
  blocked := false; begin insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'Bad', '{"a":1}'); exception when others then blocked := true; end; assert blocked, 'rules must be a list';
  blocked := false; begin insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '22222222-0000-0000-0000-00000000000b', 'Not mine', '[{"a":1}]'); exception when others then blocked := true; end; assert blocked, 'cannot create in another user''s project';
  blocked := false; begin update customer_segments set project_id = '11111111-0000-0000-0000-0000000000a2' where name = 'Big spenders'; exception when others then blocked := true; end; assert blocked, 'cannot be moved to another project';
  for i in 1..49 loop insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'S' || i, '[{"a":1}]'); end loop;
  blocked := false; begin insert into customer_segments (user_id, project_id, name, rules) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'One too many', '[{"a":1}]'); exception when others then blocked := true; end; assert blocked, 'limit of 50 per project';
end $$;
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin
  assert (select count(*) from customer_segments) = 0, 'B sees none of A''s segments';
  update customer_segments set name = 'hacked'; delete from customer_segments;
end $$;
reset role;
select count(*) as segments_left from customer_segments;
select 'CRM TESTS PASSED' as result;
