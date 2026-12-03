-- WhatsApp (schema 0001-0016): consent and the 24-hour window are enforced at send time, template approval, idempotency, STOP replies, secrets, tenant isolation.  psql -f tests/whatsapp.test.sql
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
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');
reset role;
insert into customers (id, user_id, project_id, source, name, phone, phone_normalized, whatsapp_marketing_consent) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Ayesha', '0300 1111111', '+923001111111', 'subscribed'),
  ('c1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Bilal', '0300 2222222', '+923002222222', 'unknown'),
  ('c1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Cara', null, null, 'subscribed'),
  ('c1000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Dina', '0300 4444444', '+923004444444', 'unsubscribed'),
  ('c1000000-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Esha', '0300 5555555', '+923005555555', 'subscribed');
insert into whatsapp_connections (user_id, project_id, waba_id, phone_number_id, access_token_enc, app_secret_enc, verify_token_enc, status) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '123456789', '987654321', 'v1.secret', 'v1.secret', 'v1.secret', 'connected');
insert into whatsapp_templates (id, user_id, project_id, name, language, category, status, body, param_count) values
  ('d1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'eid_offer', 'en', 'MARKETING', 'APPROVED', 'Hi {{1}}, Eid sale!', 1),
  ('d1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'order_update', 'en', 'UTILITY', 'APPROVED', 'Hi {{1}}, order {{2}} update', 2),
  ('d1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'pending_one', 'en', 'MARKETING', 'PENDING', 'Hi', 0);

-- ============ 1. owner side
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  blocked := false; begin perform access_token_enc from whatsapp_connections; exception when others then blocked := true; end; assert blocked, 'the access token is never readable by the browser';
  blocked := false; begin perform app_secret_enc from whatsapp_connections; exception when others then blocked := true; end; assert blocked, 'the app secret is never readable';
  blocked := false; begin update whatsapp_connections set tx_optin_confirmed = true; exception when others then blocked := true; end; assert blocked, 'connection changes go through the server';
  blocked := false; begin update whatsapp_templates set status = 'APPROVED'; exception when others then blocked := true; end; assert blocked, 'templates cannot be edited in the browser, only synced from Meta';
  assert (select count(*) from whatsapp_templates) = 3 and (select count(*) from whatsapp_connections) = 1, 'owner sees templates and the connection';
  insert into whatsapp_rules (project_id, user_id, event, template_id, params) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'order_received', 'd1000000-0000-0000-0000-000000000002', '["{{customer_name}}","{{order_id}}"]');
  blocked := false; begin insert into whatsapp_rules (project_id, user_id, event, template_id) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'order_received', 'd1000000-0000-0000-0000-000000000002'); exception when others then blocked := true; end; assert blocked, 'one rule per event';
  blocked := false; begin insert into whatsapp_campaigns (id, project_id, user_id, name, status) values ('e1000000-0000-0000-0000-000000000009', '11111111-0000-0000-0000-00000000000a', auth.uid(), 'Sneaky', 'sent'); exception when others then blocked := true; end; assert blocked, 'campaigns start as drafts';
  insert into whatsapp_campaigns (id, project_id, user_id, name, template_id, params, audience) values ('e1000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-00000000000a', auth.uid(), 'Eid', 'd1000000-0000-0000-0000-000000000001', '["{{customer_name}}"]', 'all');
  insert into whatsapp_campaigns (id, project_id, user_id, name, template_id, params, audience) values ('e1000000-0000-0000-0000-000000000002', '11111111-0000-0000-0000-00000000000a', auth.uid(), 'Pending', 'd1000000-0000-0000-0000-000000000003', '[]', 'all');
  blocked := false; begin update whatsapp_campaigns set status = 'sending' where id = 'e1000000-0000-0000-0000-000000000001'; exception when others then blocked := true; end; assert blocked, 'owner cannot start a campaign directly';
  blocked := false; begin insert into whatsapp_messages (user_id, project_id, direction, kind, phone, idempotency_key) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'out', 'promotional', '+923001111111', 'forged'); exception when others then blocked := true; end; assert blocked, 'users cannot write messages';
end $$;
reset role;

-- ============ 2. campaign queueing: only subscribed people with a number, only approved templates
do $$ declare r jsonb; blocked boolean; begin
  blocked := false; begin perform wa_queue_campaign('e1000000-0000-0000-0000-000000000002', array['c1000000-0000-0000-0000-000000000001']::uuid[]); exception when others then blocked := true; end; assert blocked, 'a template that is not approved cannot be sent';
  r := wa_queue_campaign('e1000000-0000-0000-0000-000000000001', array['c1000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000002','c1000000-0000-0000-0000-000000000003','c1000000-0000-0000-0000-000000000004','c1000000-0000-0000-0000-000000000005']::uuid[]);
  assert (r->>'queued')::int = 2 and (r->>'skipped')::int = 3, 'only subscribed people with a number: ' || r;
  assert (select skip_reason from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000002') = 'no_consent', 'unknown is not consent';
  assert (select skip_reason from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000004') = 'no_consent', 'unsubscribed is not consent';
  assert (select skip_reason from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000003') = 'no_phone', 'no number';
  blocked := false; begin perform wa_queue_campaign('e1000000-0000-0000-0000-000000000001', '{}'); exception when others then blocked := true; end; assert blocked, 'a started campaign cannot be queued again';
end $$;

-- ============ 3. consent is re-checked at claim time, template approval too
do $$ declare n int; begin
  update customers set whatsapp_marketing_consent = 'unsubscribed' where id = 'c1000000-0000-0000-0000-000000000005';
  select count(*) into n from wa_claim_batch('11111111-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000001', 'promotional', 10);
  assert n = 1, 'the person who withdrew consent is not claimed: ' || n;
  assert (select skip_reason from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000005') = 'consent_withdrawn', 'recorded as withdrawn';
  perform wa_record_result((select id from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000001'), false, null, null, '131000', 'temporary', true);
  assert (select status from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000001') = 'queued', 'a temporary failure is retried';
  update whatsapp_templates set status = 'PAUSED' where id = 'd1000000-0000-0000-0000-000000000001';
  assert (select count(*) from wa_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'promotional', 10)) = 0, 'a template that lost approval is not sent';
  assert (select skip_reason from whatsapp_messages where customer_id = 'c1000000-0000-0000-0000-000000000001') = 'template_not_approved', 'recorded';
  update whatsapp_templates set status = 'APPROVED' where id = 'd1000000-0000-0000-0000-000000000001';
end $$;

-- ============ 4. order notifications: permission, attestation, idempotency
do $$ declare a uuid; b uuid; c uuid; d uuid; begin
  a := wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'order_received', 'd1000000-0000-0000-0000-000000000002', 'tx:1:order_received', '{"order_id":"1"}');
  assert a is not null and (select status from whatsapp_messages where id = a) = 'queued', 'subscribed customers get order updates';
  assert wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'order_received', 'd1000000-0000-0000-0000-000000000002', 'tx:1:order_received', '{}') is null, 'the same order event never queues twice';
  b := wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', null, 'order_received', 'd1000000-0000-0000-0000-000000000002', 'tx:2:order_received', '{}');
  assert (select skip_reason from whatsapp_messages where id = b) = 'no_permission', 'unknown consent needs the owner''s opt-in confirmation';
  update whatsapp_connections set tx_optin_confirmed = true where project_id = '11111111-0000-0000-0000-00000000000a';
  c := wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', null, 'order_received', 'd1000000-0000-0000-0000-000000000002', 'tx:3:order_received', '{}');
  assert (select status from whatsapp_messages where id = c) = 'queued', 'confirmed opt-in allows order updates for unknown consent';
  d := wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000004', null, 'order_received', 'd1000000-0000-0000-0000-000000000002', 'tx:4:order_received', '{}');
  assert (select skip_reason from whatsapp_messages where id = d) = 'no_permission', 'opted-out people never get messages';
  assert wa_allowed('promotional', 'unknown', true) = false, 'order-update permission is never marketing consent';
end $$;

-- ============ 5. provider status, error 131050, inbound, STOP, 24-hour window
do $$ declare id1 uuid; r jsonb; blocked boolean; q uuid; begin
  select id into id1 from whatsapp_messages where idempotency_key = 'tx:1:order_received';
  update whatsapp_messages set status = 'sending' where id = id1;
  perform wa_record_result(id1, true, 'wamid.AAA', 'Hi Ayesha', null, null, false);
  assert wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.AAA', 'delivered', now(), null, null) = 'ok', 'delivered';
  perform wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.AAA', 'sent', now(), null, null);
  assert (select status from whatsapp_messages where id = id1) = 'delivered', 'status never moves backwards';
  perform wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.AAA', 'read', now(), null, null);
  perform wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.AAA', 'failed', now(), '131000', 'late');
  assert (select status from whatsapp_messages where id = id1) = 'read', 'a late failure does not overwrite read';
  assert wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.NOPE', 'read', now(), null, null) = 'unknown_message', 'unknown message ignored';
  -- 131050: the person stopped marketing in WhatsApp
  update whatsapp_messages set status = 'sent', provider_id = 'wamid.BBB' where idempotency_key = 'tx:3:order_received';
  perform wa_apply_status('11111111-0000-0000-0000-00000000000a', 'wamid.BBB', 'failed', now(), '131050', 'user stopped');
  assert (select whatsapp_marketing_consent from customers where id = 'c1000000-0000-0000-0000-000000000002') = 'unsubscribed', 'error 131050 withdraws consent';
  -- inbound
  r := wa_record_inbound('11111111-0000-0000-0000-00000000000a', 'wamid.IN1', '+923001111111', 'Where is my order?', 'text', now());
  assert (r->>'stored')::boolean and not (r->>'opted_out')::boolean, 'inbound stored';
  assert (wa_record_inbound('11111111-0000-0000-0000-00000000000a', 'wamid.IN1', '+923001111111', 'Where is my order?', 'text', now())->>'duplicate')::boolean, 'duplicate deliveries are ignored';
  assert (select customer_id from whatsapp_messages where provider_id = 'wamid.IN1') = 'c1000000-0000-0000-0000-000000000001', 'linked to the customer by phone';
  assert wa_window_open('11111111-0000-0000-0000-00000000000a', '+923001111111'), 'window open after a customer message';
  assert not wa_window_open('11111111-0000-0000-0000-00000000000a', '+923009999999'), 'window closed for others';
  q := wa_queue_reply('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'It ships today', 'reply:1');
  assert q is not null, 'reply inside the window';
  blocked := false; begin perform wa_queue_reply('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000005', 'hello', 'reply:2'); exception when others then blocked := true; end; assert blocked, 'no reply to someone who opted out';
  update whatsapp_messages set occurred_at = now() - interval '30 hours' where provider_id = 'wamid.IN1';
  blocked := false; begin perform wa_queue_reply('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'late', 'reply:3'); exception when others then blocked := true; end; assert blocked, 'no free text after 24 hours';
  assert (select count(*) from wa_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'service', 10)) = 0, 'a queued reply is dropped when the window closed meanwhile';
  assert (select skip_reason from whatsapp_messages where id = q) = 'window_closed', 'recorded';
  -- STOP
  r := wa_record_inbound('11111111-0000-0000-0000-00000000000a', 'wamid.IN2', '+923001111111', '  Stop ', 'text', now());
  assert (r->>'opted_out')::boolean and (select whatsapp_marketing_consent from customers where id = 'c1000000-0000-0000-0000-000000000001') = 'unsubscribed', 'STOP withdraws consent';
  r := wa_record_inbound('11111111-0000-0000-0000-00000000000a', 'wamid.IN3', '+923005555555', 'start', 'text', now());
  assert (select whatsapp_marketing_consent from customers where id = 'c1000000-0000-0000-0000-000000000005') = 'unsubscribed', 'an inbound message never grants consent';
end $$;

-- ============ 6. cancel
do $$ begin
  insert into whatsapp_campaigns (id, project_id, user_id, name, template_id, params, status) values ('e1000000-0000-0000-0000-000000000003', '11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'C', 'd1000000-0000-0000-0000-000000000001', '["x"]', 'draft');
  update customers set whatsapp_marketing_consent = 'subscribed' where id = 'c1000000-0000-0000-0000-000000000005';
  perform wa_queue_campaign('e1000000-0000-0000-0000-000000000003', array['c1000000-0000-0000-0000-000000000005']::uuid[]);
  assert wa_cancel_campaign('e1000000-0000-0000-0000-000000000003') = 1, 'cancel skips queued messages';
  assert (select status from whatsapp_campaigns where id = 'e1000000-0000-0000-0000-000000000003') = 'cancelled', 'campaign cancelled';
end $$;

-- ============ 6b. an interrupted send is never repeated
update customers set whatsapp_marketing_consent = 'subscribed' where id = 'c1000000-0000-0000-0000-000000000001';
select wa_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'order_processing', 'd1000000-0000-0000-0000-000000000002', 'tx:9:order_processing', '{}') is not null as queued;
select count(*) as claimed from wa_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'transactional', 10);
alter table whatsapp_messages disable trigger trg_wa_messages_updated;
update whatsapp_messages set updated_at = now() - interval '1 hour' where idempotency_key = 'tx:9:order_processing';
alter table whatsapp_messages enable trigger trg_wa_messages_updated;
select count(*) as reclaimed from wa_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'transactional', 10);
do $$ begin
  assert (select status from whatsapp_messages where idempotency_key = 'tx:9:order_processing') = 'failed', 'a stuck send is marked failed, not sent again';
end $$;

-- ============ 7. tenant isolation
set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ declare blocked boolean; begin
  assert (select count(*) from whatsapp_messages) = 0 and (select count(*) from whatsapp_campaigns) = 0 and (select count(*) from whatsapp_templates) = 0 and (select count(*) from whatsapp_connections) = 0 and (select count(*) from whatsapp_rules) = 0, 'B sees none of A''s WhatsApp data';
  blocked := false; begin perform wa_queue_reply('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'x', 'k'); exception when others then blocked := true; end; assert blocked, 'users cannot call the sending functions';
  assert (wa_campaign_stats('e1000000-0000-0000-0000-000000000001')->>'sent')::int = 0, 'stats respect row security';
  update whatsapp_campaigns set name = 'hacked'; delete from whatsapp_rules;
end $$;
reset role;
select count(*) as rules_left from whatsapp_rules;
select 'WHATSAPP TESTS PASSED' as result;
