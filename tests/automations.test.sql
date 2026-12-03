-- Automations (schema 0001-0017): duplicate prevention, frequency caps, claiming and locking, retries, consent at send time, tenant isolation.  psql -f tests/automations.test.sql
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
insert into email_suppressions (project_id, user_id, email_normalized, reason) values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'cara@mail.com', 'hard_bounce');
insert into email_templates (id, user_id, project_id, name, kind, subject, body) values
  ('f1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'Welcome', 'promotional', 'Hi', 'Welcome'),
  ('f2000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'Other', 'promotional', 'Hi', 'x');
insert into whatsapp_connections (user_id, project_id, waba_id, phone_number_id, status) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '123456789', '987654321', 'connected');
insert into whatsapp_templates (id, user_id, project_id, name, language, category, status, body, param_count) values ('d1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'followup', 'en', 'UTILITY', 'APPROVED', 'Hi {{1}}', 1);
insert into automation_workflows (id, user_id, project_id, name, trigger, trigger_value, steps, cap_days, status) values
  ('a1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'Welcome', 'customer_created', null, '[{"type":"email"}]', 7, 'active'),
  ('a1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'Paused one', 'order_placed', null, '[]', 0, 'paused'),
  ('a2000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'Other shop', 'order_placed', null, '[]', 0, 'active');

-- ============ 1. the browser can only read
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  assert (select count(*) from automation_workflows) = 2, 'owner sees own workflows';
  blocked := false; begin insert into automation_workflows (project_id, user_id, name, trigger) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'x', 'order_placed'); exception when others then blocked := true; end; assert blocked, 'workflows are written by the server only';
  blocked := false; begin update automation_workflows set status = 'active'; exception when others then blocked := true; end; assert blocked, 'no direct updates';
  blocked := false; begin delete from automation_workflows; exception when others then blocked := true; end; assert blocked, 'no direct deletes';
  blocked := false; begin perform automation_enqueue_run('a1000000-0000-0000-0000-000000000001', null, 'k', '{}'); exception when others then blocked := true; end; assert blocked, 'users cannot start runs';
end $$;
reset role;
do $$ declare blocked boolean; begin
  blocked := false; begin insert into automation_workflows (project_id, user_id, name, trigger, steps) values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'x', 'order_placed', '[1,2,3,4,5,6,7,8,9,10,11]'); exception when others then blocked := true; end; assert blocked, 'at most 10 steps';
  blocked := false; begin insert into automation_workflows (project_id, user_id, name, trigger) values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'x', 'telepathy'); exception when others then blocked := true; end; assert blocked, 'unknown trigger';
  blocked := false; begin insert into automation_workflows (project_id, user_id, name, trigger) values ('22222222-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-00000000000a', 'x', 'order_placed'); exception when others then blocked := true; end; assert blocked, 'workflow must belong to the owner''s project';
end $$;

-- ============ 2. duplicate prevention and frequency caps
do $$ declare r1 uuid; r2 uuid; r3 uuid; b uuid; blocked boolean; begin
  r1 := automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'cust:1', '{"customer_name":"Ayesha"}');
  assert r1 is not null, 'first event starts a run';
  assert automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'cust:1', '{}') is null, 'the same event never starts it twice';
  r2 := automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'cust:1b', '{}');
  assert (select status from automation_runs where id = r2) = 'stopped' and (select stop_reason from automation_runs where id = r2) = 'frequency_cap', 'a second run inside the 7-day cap is recorded as stopped';
  r3 := automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000002', 'cust:2', '{}');
  assert (select status from automation_runs where id = r3) = 'active', 'the cap is per customer';
  b := automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000003', 'seg:vip:3', '{}', 'baseline');
  assert (select status from automation_runs where id = b) = 'baseline' and (select finished_at from automation_runs where id = b) is not null, 'baseline runs are recorded but never executed';
  assert automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000003', 'seg:vip:3', '{}') is null, 'a baselined member does not start a run later';
  assert (select count(*) from automation_runs where customer_id = 'c1000000-0000-0000-0000-000000000003') = 1, 'one record';
  blocked := false; begin perform automation_enqueue_run('a1000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', 'x', '{}'); exception when others then blocked := true; end; assert blocked, 'a customer of another shop cannot be enrolled';
  blocked := false; begin perform automation_enqueue_run('a1000000-0000-0000-0000-000000000001', null, 'x2', '{}', 'completed'); exception when others then blocked := true; end; assert blocked, 'only active or baseline runs can be created';
end $$;

-- ============ 3. claiming, locking, pausing
do $$ declare n int; begin
  perform automation_enqueue_run('a1000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000001', 'order:1', '{}');
  select count(*) into n from automation_claim_runs(10); assert n = 2, 'the two active runs of the active workflow are claimed, not the paused workflow''s: ' || n;
  select count(*) into n from automation_claim_runs(10); assert n = 0, 'a claimed run is locked: no second worker takes it';
  update automation_runs set locked_until = now() - interval '1 minute' where trigger_key = 'cust:1';
  select count(*) into n from automation_claim_runs(10); assert n = 1, 'a lock that expired (crashed worker) frees the run';
  update automation_runs set next_run_at = now() + interval '1 day', locked_until = null where trigger_key = 'cust:1';
  select count(*) into n from automation_claim_runs(10); assert n = 0, 'a run that is waiting is not due';
  update automation_workflows set status = 'active' where id = 'a1000000-0000-0000-0000-000000000002';
  update automation_runs set locked_until = null where trigger_key = 'order:1';
  select count(*) into n from automation_claim_runs(10); assert n = 1, 'a resumed workflow''s runs continue';
end $$;

-- ============ 4. advance, fail, retry, stop
do $$ declare id1 uuid; st text; begin
  select id into id1 from automation_runs where trigger_key = 'cust:2';
  perform automation_advance(id1, 2, now() + interval '3 days', 'active', null);
  assert (select step_index from automation_runs where id = id1) = 2 and (select next_run_at from automation_runs where id = id1) > now() + interval '2 days', 'wait step schedules the run';
  assert automation_fail(id1, 'db blip') = 'active', 'first failure is retried later';
  assert (select attempts from automation_runs where id = id1) = 1, 'counted';
  assert (select next_run_at from automation_runs where id = id1) > now() + interval '4 minutes', 'with a pause';
  perform automation_fail(id1, 'again'); st := automation_fail(id1, 'third');
  assert st = 'failed' and (select last_error from automation_runs where id = id1) = 'third', 'after 3 failures the run is marked failed with the error';
  assert (select finished_at from automation_runs where id = id1) is not null, 'finished';
  assert automation_retry(id1), 'a failed run can be retried';
  assert (select status from automation_runs where id = id1) = 'active' and (select attempts from automation_runs where id = id1) = 0, 'retry resets it';
  assert not automation_retry(id1), 'only failed runs can be retried';
  assert automation_stop(id1, 'cancelled by owner'), 'active run can be stopped';
  assert (select status from automation_runs where id = id1) = 'stopped', 'stopped';
  perform automation_advance(id1, 5, null, 'completed', null);
  assert (select status from automation_runs where id = id1) = 'stopped', 'a finished run cannot be moved again';
  perform automation_log(id1, 0, 'email', 'ok', 'queued');
  assert (select count(*) from automation_logs where run_id = id1) = 1, 'log written';
end $$;

-- ============ 5. email sends: consent, suppression, idempotency
do $$ declare r jsonb; blocked boolean; begin
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'f1000000-0000-0000-0000-000000000001', 'promotional', 'a:run1:0', '{"customer_name":"Ayesha"}', 'a1000000-0000-0000-0000-000000000001');
  assert (r->>'queued')::boolean, 'subscribed customer is queued';
  assert (email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'f1000000-0000-0000-0000-000000000001', 'promotional', 'a:run1:0', '{}', null)->>'duplicate')::boolean, 'the same run and step never sends twice';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', null, 'f1000000-0000-0000-0000-000000000001', 'promotional', 'a:run2:0', '{}', null);
  assert r->>'skip_reason' = 'no_consent', 'unknown consent is not consent';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000003', null, 'f1000000-0000-0000-0000-000000000001', 'promotional', 'a:run3:0', '{}', null);
  assert r->>'skip_reason' = 'suppressed', 'bounced address';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'bilal@mail.com', 'f1000000-0000-0000-0000-000000000001', 'transactional', 'a:run4:0', '{}', null);
  assert (r->>'queued')::boolean, 'an order update does not need marketing consent';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000003', 'cara@mail.com', 'f1000000-0000-0000-0000-000000000001', 'transactional', 'a:run5:0', '{}', null);
  assert r->>'skip_reason' = 'suppressed', 'a bounced address gets no email of any kind';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', null, 'not-an-address', 'f1000000-0000-0000-0000-000000000001', 'transactional', 'a:run6:0', '{}', null);
  assert r->>'skip_reason' = 'no_email', 'bad address';
  r := email_queue_automation('11111111-0000-0000-0000-00000000000a', null, 'someone@mail.com', 'f1000000-0000-0000-0000-000000000001', 'promotional', 'a:run7:0', '{}', null);
  assert not (r->>'queued')::boolean, 'a promotional email needs a known, subscribed customer';
  assert exists (select 1 from message_logs where idempotency_key = 'a:run1:0' and automation_id = 'a1000000-0000-0000-0000-000000000001' and template_id = 'f1000000-0000-0000-0000-000000000001'), 'linked to the automation and template';
  blocked := false; begin perform email_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', null, 'f2000000-0000-0000-0000-000000000001', 'promotional', 'a:run8:0', '{}', null); exception when others then blocked := true; end; assert blocked, 'another shop''s template is refused';
  -- consent withdrawn between queuing and sending
  update customers set email_marketing_consent = 'unsubscribed' where id = 'c1000000-0000-0000-0000-000000000001';
  assert (select count(*) from email_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'promotional', 10)) = 0, 'withdrawn consent stops the queued automation email';
  assert (select skip_reason from message_logs where idempotency_key = 'a:run1:0') = 'consent_withdrawn', 'recorded';
  assert (select template_id from email_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'transactional', 10) limit 1) = 'f1000000-0000-0000-0000-000000000001', 'claim returns the template id';
end $$;

-- ============ 6. WhatsApp sends
do $$ declare r jsonb; begin
  update customers set email_marketing_consent = 'subscribed' where id = 'c1000000-0000-0000-0000-000000000001';
  r := wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'promotional', 'a:run1:1', '{"_params":["Ayesha"]}', 'a1000000-0000-0000-0000-000000000001');
  assert (r->>'queued')::boolean, 'subscribed customer is queued';
  assert (wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'promotional', 'a:run1:1', '{}', null)->>'duplicate')::boolean, 'no duplicates';
  assert wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'promotional', 'a:run2:1', '{}', null)->>'skip_reason' = 'no_consent', 'unknown is not marketing consent';
  assert wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'transactional', 'a:run3:1', '{}', null)->>'skip_reason' = 'no_permission', 'order updates need opt-in confirmation for unknown consent';
  update whatsapp_connections set tx_optin_confirmed = true where project_id = '11111111-0000-0000-0000-00000000000a';
  assert (wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'transactional', 'a:run4:1', '{}', null)->>'queued')::boolean, 'with the owner''s opt-in confirmation';
  assert wa_queue_automation('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000003', 'd1000000-0000-0000-0000-000000000001', 'promotional', 'a:run5:1', '{}', null)->>'skip_reason' = 'no_phone', 'no number';
  assert exists (select 1 from whatsapp_messages where idempotency_key = 'a:run1:1' and automation_id = 'a1000000-0000-0000-0000-000000000001'), 'linked to the automation';
  update whatsapp_templates set status = 'PAUSED';
  assert (select count(*) from wa_claim_batch('11111111-0000-0000-0000-00000000000a', null, null, 10)) = 0, 'a template that lost approval is not sent';
end $$;

-- ============ 7. condition facts
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'a.example');
insert into orders (id, user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values
  ('d0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#1', '2026-11-01', 'delivered', 'collected', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w1', 'c1000000-0000-0000-0000-000000000001'),
  ('d0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#2', '2026-11-20', 'cancelled', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w2', 'c1000000-0000-0000-0000-000000000001');
do $$ declare s jsonb; begin
  s := automation_customer_state('c1000000-0000-0000-0000-000000000001', '2026-11-10T00:00:00Z');
  assert (s->>'order_count')::int = 1 and not (s->>'purchased_since')::boolean, 'cancelled orders do not count as a purchase: ' || s;
  s := automation_customer_state('c1000000-0000-0000-0000-000000000001', '2026-10-30T00:00:00Z');
  assert (s->>'purchased_since')::boolean, 'a purchase after the trigger is seen';
  assert (automation_customer_state('c1000000-0000-0000-0000-000000000099', now())->>'found')::boolean = false, 'unknown customer';
end $$;

-- ============ 8. tenant isolation
set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ declare blocked boolean; begin
  assert (select count(*) from automation_workflows) = 1 and (select count(*) from automation_runs) = 0 and (select count(*) from automation_logs) = 0, 'B sees only B''s workflows and none of A''s runs';
  assert (automation_stats('a1000000-0000-0000-0000-000000000001')->>'active')::int = 0, 'stats respect row security';
  blocked := false; begin perform email_queue_automation('22222222-0000-0000-0000-00000000000b', null, 'x@y.test', 'f2000000-0000-0000-0000-000000000001', 'transactional', 'k', '{}', null); exception when others then blocked := true; end; assert blocked, 'users cannot call the queue functions';
end $$;
reset role;
select 'AUTOMATION TESTS PASSED' as result;
