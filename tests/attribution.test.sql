-- Attribution (schema 0001-0018): one source per order, click beats exposure, attributed rows never change, message stats, tenant isolation.  psql -f tests/attribution.test.sql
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
\i supabase/migrations/0014_tracking.sql
\i supabase/migrations/0015_email.sql
\i supabase/migrations/0016_whatsapp.sql
\i supabase/migrations/0017_automations.sql
\i supabase/migrations/0018_attribution.sql
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');
reset role;
insert into customers (id, user_id, project_id, source, name, email, email_normalized, phone, phone_normalized, email_marketing_consent, whatsapp_marketing_consent) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Ayesha', 'ayesha@mail.com', 'ayesha@mail.com', '0300 1111111', '+923001111111', 'subscribed', 'subscribed'),
  ('c1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Bilal', 'bilal@mail.com', 'bilal@mail.com', '0300 2222222', '+923002222222', 'unknown', 'unknown'),
  ('c1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Cara', 'cara@mail.com', 'cara@mail.com', null, null, 'subscribed', 'subscribed'),
  ('c2000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'manual', 'Other', 'o@mail.com', 'o@mail.com', null, null, 'subscribed', 'subscribed');
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'a.example');
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values
  ('d0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#1', '2026-11-01', 'delivered', 'collected', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w1', 'c1000000-0000-0000-0000-000000000001'),
  ('d0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#2', '2026-11-02', 'delivered', 'collected', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w2', 'c1000000-0000-0000-0000-000000000002');
insert into email_campaigns (id, user_id, project_id, name, subject, body) values
  ('e1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'Eid sale', 'Eid', 'Hello'),
  ('e1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'Other', 'x', 'y');
insert into whatsapp_campaigns (id, user_id, project_id, name) values ('f1000000-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'WA promo');

-- ============ 1. one source per order: first writer wins, a click upgrades an exposure, attributed never changes
do $$ declare r text; n int; begin
  r := attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'influenced', 'email', 'email_campaign', 'e1000000-0000-0000-0000-000000000001', null, null, '2026-11-01T08:00:00Z', '2026-11-01T10:00:00Z', 'delivered 2h before');
  assert r = 'inserted', 'first row: ' || r;
  r := attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'influenced', 'whatsapp', 'whatsapp_campaign', null, 'f1000000-0000-0000-0000-0000000000a1', null, '2026-11-01T09:00:00Z', '2026-11-01T10:00:00Z', 'second exposure');
  assert r = 'kept', 'a second exposure does not replace or add: ' || r;
  r := attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'attributed', 'whatsapp', 'whatsapp_campaign', null, 'f1000000-0000-0000-0000-0000000000a1', null, '2026-11-01T09:30:00Z', '2026-11-01T10:00:00Z', 'click');
  assert r = 'upgraded', 'a click upgrades the exposure: ' || r;
  r := attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'attributed', 'email', 'email_campaign', 'e1000000-0000-0000-0000-000000000002', null, null, '2026-11-01T09:45:00Z', '2026-11-01T10:00:00Z', 'later click');
  assert r = 'kept', 'an attributed order never moves to another campaign: ' || r;
  r := attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'influenced', 'email', 'email_campaign', 'e1000000-0000-0000-0000-000000000001', null, null, '2026-11-01T08:00:00Z', '2026-11-01T10:00:00Z', 'x');
  assert r = 'kept', 'an exposure never downgrades a click';
  select count(*) into n from attribution_touchpoints where order_id = 'd0000000-0000-0000-0000-000000000001'; assert n = 1, 'exactly one row per order';
  assert (select channel from attribution_touchpoints where order_id = 'd0000000-0000-0000-0000-000000000001') = 'whatsapp' and (select whatsapp_campaign_id from attribution_touchpoints where order_id = 'd0000000-0000-0000-0000-000000000001') is not null, 'the winning click is stored';
end $$;
do $$ declare blocked boolean; begin
  blocked := false; begin perform attribution_record('22222222-0000-0000-0000-00000000000b', 'd0000000-0000-0000-0000-000000000001', 'attributed', 'email', 'email_campaign', null, null, null, now(), now(), 'x'); exception when others then blocked := true; end; assert blocked, 'an order cannot be attributed through another store';
  blocked := false; begin perform attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000002', 'guess', 'email', 'email_campaign', null, null, null, now(), now(), 'x'); exception when others then blocked := true; end; assert blocked, 'unknown levels are refused';
  blocked := false; begin insert into attribution_touchpoints (user_id, project_id, order_id, level, channel, source_kind, touch_at, order_at, evidence) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000002', 'attributed', 'email', 'email_campaign', '2026-11-03', '2026-11-02', 'x'); exception when check_violation then blocked := true; end; assert blocked, 'a touch cannot be after the order';
end $$;

-- ============ 2. message stats
insert into message_logs (user_id, project_id, kind, customer_id, campaign_id, to_address, status, idempotency_key, delivered_at, first_opened_at, first_clicked_at) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'promotional', 'c1000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', 'a@x.test', 'delivered', 'key1', now(), now(), now()),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'promotional', 'c1000000-0000-0000-0000-000000000002', 'e1000000-0000-0000-0000-000000000001', 'b@x.test', 'sent', 'key2', null, null, null),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'promotional', 'c1000000-0000-0000-0000-000000000003', 'e1000000-0000-0000-0000-000000000001', 'c@x.test', 'failed', 'key3', null, null, null),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'promotional', 'c1000000-0000-0000-0000-000000000003', 'e1000000-0000-0000-0000-000000000001', 'd@x.test', 'skipped', 'key4', null, null, null),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'transactional', 'c1000000-0000-0000-0000-000000000001', null, 'a@x.test', 'sent', 'key5', null, null, null);
insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, campaign_id, phone, status, idempotency_key, delivered_at, read_at) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'out', 'promotional', 'c1000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-0000000000a1', '+923001111111', 'read', 'wam1', now(), now()),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'out', 'promotional', 'c1000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-0000000000a1', '+923002222222', 'delivered', 'wam2', now(), null);
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare e record; w record; begin
  select * into e from campaign_message_stats('11111111-0000-0000-0000-00000000000a', now() - interval '1 day', now() + interval '1 day') where channel = 'email';
  assert e.total = 4 and e.sent = 2 and e.delivered = 1 and e.failed = 1 and e.skipped = 1 and e.opened = 1 and e.clicked = 1, 'email counts: ' || e::text;
  select * into w from campaign_message_stats('11111111-0000-0000-0000-00000000000a', now() - interval '1 day', now() + interval '1 day') where channel = 'whatsapp';
  assert w.total = 2 and w.sent = 2 and w.delivered = 2 and w.opened = 1 and w.clicked = 0, 'whatsapp counts: ' || w::text;
  assert (select count(*) from campaign_message_stats('11111111-0000-0000-0000-00000000000a', now() + interval '1 day', now() + interval '2 day')) = 0, 'the date range applies';
  assert (select count(*) from attribution_touchpoints) = 1, 'the owner can read their rows';
  assert (select count(*) from campaign_message_stats('22222222-0000-0000-0000-00000000000b', now() - interval '1 day', now() + interval '1 day')) = 0, 'no other store''s counts';
end $$;
do $$ declare blocked boolean; begin
  blocked := false; begin update attribution_touchpoints set level = 'influenced'; exception when others then blocked := true; end; assert blocked, 'the browser cannot change attribution';
  blocked := false; begin delete from attribution_touchpoints; exception when others then blocked := true; end; assert blocked, 'the browser cannot delete attribution';
  blocked := false; begin perform attribution_record('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000002', 'attributed', 'email', 'email_campaign', null, null, null, now(), now(), 'x'); exception when others then blocked := true; end; assert blocked, 'the browser cannot call the writer';
end $$;
reset role;
set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from attribution_touchpoints) = 0, 'another owner sees nothing'; end $$;
reset role;
select 'ATTRIBUTION TESTS PASSED' as result;
