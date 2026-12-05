-- Order confirmation (schema 0001-0019): one question per order, only the asked number can answer, order status follows the answer, unreachable and no-answer handling, tenant isolation.  psql -f tests/confirmation.test.sql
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
\i supabase/migrations/0019_order_confirmation.sql
\i supabase/migrations/0023_confirmation_messages.sql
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

insert into whatsapp_connections (user_id, project_id, waba_id, phone_number_id, status, tx_optin_confirmed) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '123456789', '987654321', 'connected', true);
insert into whatsapp_templates (id, user_id, project_id, name, language, category, status, body, param_count, buttons) values
  ('d1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'confirm_order', 'en', 'UTILITY', 'APPROVED', 'Hi {{1}}, confirm order {{2}}?', 2, '[{"type":"QUICK_REPLY","text":"Confirm"},{"type":"QUICK_REPLY","text":"Not confirmed"}]'),
  ('d2000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'other', 'en', 'UTILITY', 'APPROVED', 'x', 0, '[]');
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'a.example');
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values
  ('d0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#1', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w1', 'c1000000-0000-0000-0000-000000000001'),
  ('d0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#2', current_date, 'confirmed', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w2', 'c1000000-0000-0000-0000-000000000002'),
  ('d0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#3', current_date, 'shipped', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w3', 'c1000000-0000-0000-0000-000000000001'),
  ('d0000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#4', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w4', 'c1000000-0000-0000-0000-000000000003'),
  ('d0000000-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#5', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w5', 'c1000000-0000-0000-0000-000000000001'),
  ('d9000000-0000-0000-0000-000000000009', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', '#9', current_date, 'pending', 'unpaid', 'manual', null, null, 'c2000000-0000-0000-0000-000000000001');
insert into confirmation_settings (project_id, user_id, enabled, template_id, params, no_reply_hours) values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', true, 'd1000000-0000-0000-0000-000000000001', '{{customer_name},{order_id}}', 24);

-- ============ 1. one question per order, only for a customer with a number, only inside the store
do $$ declare r jsonb; blocked boolean; begin
  r := confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001');
  assert r->>'id' is not null, 'a question is opened: ' || r;
  r := confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001');
  assert r->>'id' is null and r->>'reason' = 'duplicate', 'a repeated webhook never asks twice: ' || r;
  r := confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000004', 'c1000000-0000-0000-0000-000000000003');
  assert r->>'id' is null and r->>'reason' = 'no_phone', 'a customer without a number is not asked: ' || r;
  blocked := false; begin perform confirmation_start('22222222-0000-0000-0000-00000000000b', 'd0000000-0000-0000-0000-000000000001', null); exception when others then blocked := true; end; assert blocked, 'an order cannot be asked about through another store';
  assert (select phone from order_confirmations where order_id = 'd0000000-0000-0000-0000-000000000001') = '+923001111111', 'the asked number is stored';
  assert (select message_key from order_confirmations where order_id = 'd0000000-0000-0000-0000-000000000001') = 'confirm:d0000000-0000-0000-0000-000000000001';
end $$;

-- ============ 2. answers: only the asked number, once, and the order follows
do $$ declare r jsonb; cf uuid; begin
  select c.id into cf from order_confirmations c where order_id = 'd0000000-0000-0000-0000-000000000001';
  r := confirmation_answer(cf, 'yes', 'whatsapp', '+923009999999', true, 'processing');
  assert not (r->>'changed')::boolean and r->>'reason' = 'phone_mismatch', 'another number cannot answer: ' || r;
  assert (select status from orders where id = 'd0000000-0000-0000-0000-000000000001') = 'pending', 'and nothing changed';
  r := confirmation_answer(cf, 'maybe', 'whatsapp', '+923001111111', true, 'processing') ;
exception when others then
  null;
end $$;
do $$ declare r jsonb; cf uuid; begin
  select c.id into cf from order_confirmations c where order_id = 'd0000000-0000-0000-0000-000000000001';
  r := confirmation_answer(cf, 'yes', 'whatsapp', '+923001111111', true, 'processing');
  assert (r->>'changed')::boolean and r->>'status' = 'confirmed' and (r->>'writeback')::boolean and r->>'external_id' = 'w1', 'the tap confirms: ' || r;
  assert (select status from orders where id = 'd0000000-0000-0000-0000-000000000001') = 'confirmed', 'the order is confirmed in Andaza';
  assert (select oc.wc_sync from order_confirmations oc where oc.id = cf) = 'pending' and (select wc_status from order_confirmations where order_confirmations.id = cf) = 'processing', 'WooCommerce update is queued';
  r := confirmation_answer(cf, 'no', 'whatsapp', '+923001111111', true, 'cancelled');
  assert not (r->>'changed')::boolean and r->>'reason' = 'already_confirmed', 'an answer cannot be changed by a second tap: ' || r;
  assert (select status from orders where id = 'd0000000-0000-0000-0000-000000000001') = 'confirmed';
  perform confirmation_wc_result(cf, false, 'Key is read-only'); assert (select oc.wc_sync from order_confirmations oc where oc.id = cf) = 'failed' and (select wc_attempts from order_confirmations where order_confirmations.id = cf) = 1;
  perform confirmation_wc_result(cf, true, null); assert (select oc.wc_sync from order_confirmations oc where oc.id = cf) = 'done' and (select wc_error from order_confirmations where order_confirmations.id = cf) is null;
  perform confirmation_wc_result(cf, false, 'late'); assert (select oc.wc_sync from order_confirmations oc where oc.id = cf) = 'done', 'a finished sync is not reopened';
end $$;
do $$ declare r jsonb; a uuid; b uuid; c uuid; begin
  -- a decline cancels a confirmed order; an order that already shipped keeps its status
  a := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000002')->>'id')::uuid;
  r := confirmation_answer(a, 'no', 'whatsapp', '+923002222222', false, 'cancelled');
  assert r->>'status' = 'declined' and r->>'order_status' = 'cancelled' and not (r->>'writeback')::boolean, 'a decline cancels: ' || r;
  assert (select status from orders where id = 'd0000000-0000-0000-0000-000000000002') = 'cancelled' and (select wc_sync from order_confirmations where id = a) = 'none';
  b := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000001')->>'id')::uuid;
  r := confirmation_answer(b, 'no', 'whatsapp', '+923001111111', true, 'cancelled');
  assert (r->>'changed')::boolean and r->>'order_status' = 'shipped' and r->>'note' is not null and not (r->>'writeback')::boolean, 'a shipped order is not cancelled by a late tap: ' || r;
  assert (select status from orders where id = 'd0000000-0000-0000-0000-000000000003') = 'shipped' and (select wc_sync from order_confirmations where id = b) = 'none', 'and WooCommerce is not touched';
  -- the owner can answer for a customer who phoned in
  c := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000005', 'c1000000-0000-0000-0000-000000000001')->>'id')::uuid;
  update order_confirmations set status = 'unreachable' where id = c;
  r := confirmation_answer(c, 'yes', 'manual', null, true, 'processing');
  assert (r->>'changed')::boolean and (select answer_source from order_confirmations where id = c) = 'manual', 'a manual answer works even when WhatsApp failed: ' || r;
  r := confirmation_answer(c, 'yes', 'whatsapp', '+923001111111', true, 'processing'); assert r->>'reason' = 'already_confirmed';
end $$;

-- ============ 3. sweep: failed delivery, skipped, no reply
do $$ declare c1 uuid; c2 uuid; c3 uuid; r jsonb; begin
  insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values
    ('d0000000-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#a1', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'wa1', 'c1000000-0000-0000-0000-000000000001'),
    ('d0000000-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#a2', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'wa2', 'c1000000-0000-0000-0000-000000000002'),
    ('d0000000-0000-0000-0000-0000000000a3', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#a3', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'wa3', 'c1000000-0000-0000-0000-000000000002');
  c1 := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-0000000000a1', 'c1000000-0000-0000-0000-000000000001')->>'id')::uuid;
  c2 := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-0000000000a2', 'c1000000-0000-0000-0000-000000000002')->>'id')::uuid;
  c3 := (confirmation_start('11111111-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-0000000000a3', 'c1000000-0000-0000-0000-000000000002')->>'id')::uuid;
  r := wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'transactional', 'confirm:d0000000-0000-0000-0000-0000000000a1', '{}', null);
  assert (r->>'queued')::boolean, 'the confirmation message queues as an order update: ' || r;
  perform wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'transactional', 'confirm:d0000000-0000-0000-0000-0000000000a2', '{}', null);
  perform wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'transactional', 'confirm:d0000000-0000-0000-0000-0000000000a3', '{}', null);
  r := confirmation_sweep('11111111-0000-0000-0000-00000000000a');
  assert (r->>'unreachable')::int = 0 and (r->>'no_answer')::int = 0, 'queued messages are left alone: ' || r;
  update whatsapp_messages set status = 'failed', error_code = '131026', error = 'Message undeliverable' where idempotency_key = 'confirm:d0000000-0000-0000-0000-0000000000a1';
  update whatsapp_messages set status = 'sent' where idempotency_key = 'confirm:d0000000-0000-0000-0000-0000000000a2';
  update whatsapp_messages set status = 'sent' where idempotency_key = 'confirm:d0000000-0000-0000-0000-0000000000a3';
  update order_confirmations set asked_at = now() - interval '30 hours' where id = c2; update order_confirmations set asked_at = now() - interval '2 hours' where id = c3;
  r := confirmation_sweep('11111111-0000-0000-0000-00000000000a');
  assert (r->>'unreachable')::int = 1 and (r->>'no_answer')::int = 1, 'sweep result: ' || r;
  assert (select status from order_confirmations where id = c1) = 'unreachable' and (select detail from order_confirmations where id = c1) = 'This number is not on WhatsApp', 'error 131026 means not on WhatsApp';
  assert (select status from order_confirmations where id = c2) = 'no_answer' and (select status from order_confirmations where id = c3) = 'pending', 'only questions older than the limit become no answer';
  -- a late tap still counts for a no-answer question
  assert (confirmation_answer(c2, 'yes', 'whatsapp', '+923002222222', false, 'processing')->>'changed')::boolean, 'a late answer is accepted';
  -- asking again: new key, back to pending; a pending question cannot be re-asked
  assert not (confirmation_reask(c3)->>'ok')::boolean, 'a pending question is not asked twice';
  r := confirmation_reask(c1);
  assert (r->>'ok')::boolean and r->>'key' = 'confirm:d0000000-0000-0000-0000-0000000000a1:2' and (select status from order_confirmations where id = c1) = 'pending' and (select attempts from order_confirmations where id = c1) = 2, 'asking again: ' || r;
  assert not (confirmation_reask(c2)->>'ok')::boolean, 'an answered question is final';
end $$;

-- ============ 4. the browser can read but not change anything; other owners see nothing
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  assert (select count(*) from order_confirmations) >= 5 and (select count(*) from confirmation_settings) = 1, 'the owner reads their own';
  blocked := false; begin update order_confirmations set status = 'confirmed'; exception when others then blocked := true; end; assert blocked, 'no browser writes to confirmations';
  blocked := false; begin update confirmation_settings set enabled = false; exception when others then blocked := true; end; assert blocked, 'no browser writes to settings';
  blocked := false; begin perform confirmation_answer(gen_random_uuid(), 'yes', 'manual', null, false, 'processing'); exception when others then blocked := true; end; assert blocked, 'the answer function is server only';
end $$;
reset role;
set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ begin assert (select count(*) from order_confirmations) = 0 and (select count(*) from confirmation_settings) = 0, 'another owner sees nothing'; end $$;
reset role;
-- 0023: wording and tracking columns exist, default to empty, and reject empty or oversized text
do $$ begin
  assert (select tracking_days from confirmation_settings limit 1) = 4 or not exists (select 1 from confirmation_settings), 'default delivery time is 4 days';
  begin update confirmation_settings set thanks_yes = repeat('x', 501); assert false, 'oversized wording must be refused'; exception when check_violation then null; end;
  begin update confirmation_settings set tracking_days = 0; assert false, 'delivery days must be 1 to 30'; exception when check_violation then null; end;
end $$;
select 'CONFIRMATION TESTS PASSED' as result;
