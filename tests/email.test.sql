-- Email (schema 0001-0015): consent is re-checked at send time, suppression, idempotency, campaign protection, secrets, tenant isolation.  psql -f tests/email.test.sql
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
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');
reset role;
insert into customers (id, user_id, project_id, source, name, email, email_normalized, email_marketing_consent) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Ayesha', 'ayesha@mail.com', 'ayesha@mail.com', 'subscribed'),
  ('c1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Bilal', 'bilal@mail.com', 'bilal@mail.com', 'unknown'),
  ('c1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Cara', 'cara@mail.com', 'cara@mail.com', 'subscribed'),
  ('c1000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Dina', null, null, 'subscribed'),
  ('c1000000-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Esha', 'esha@mail.com', 'esha@mail.com', 'unsubscribed'),
  ('c1000000-0000-0000-0000-000000000006', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Fiza', 'fiza@mail.com', 'fiza@mail.com', 'subscribed');
insert into email_suppressions (project_id, user_id, email_normalized, reason) values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'cara@mail.com', 'hard_bounce');
insert into email_connections (user_id, project_id, from_email, from_name, api_key_enc, webhook_secret_enc, status) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'hello@shop.example', 'Shop A', 'v1.secret', 'v1.secret', 'connected');

-- ============ 1. templates and campaigns (owner side)
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  insert into email_templates (project_id, user_id, name, kind, event, subject, body) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Completed', 'transactional', 'order_completed', 'Order {{order_id}} is on its way', 'Hi {{customer_name}}');
  blocked := false; begin insert into email_templates (project_id, user_id, name, kind, event, subject, body) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Dup', 'transactional', 'order_completed', 's', 'b'); exception when others then blocked := true; end; assert blocked, 'one template per order event';
  blocked := false; begin insert into email_templates (project_id, user_id, name, kind, subject, body) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'No event', 'transactional', 's', 'b'); exception when others then blocked := true; end; assert blocked, 'transactional needs an event';
  blocked := false; begin insert into email_templates (project_id, user_id, name, kind, event, subject, body) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Promo with event', 'promotional', 'order_received', 's', 'b'); exception when others then blocked := true; end; assert blocked, 'promotional has no event';
  blocked := false; begin insert into email_templates (project_id, user_id, name, kind, subject, body, button_url) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Bad link', 'promotional', 's', 'b', 'javascript:alert(1)'); exception when others then blocked := true; end; assert blocked, 'only http(s) or variable links';
  insert into email_templates (project_id, user_id, name, kind, subject, body, button_url) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Good', 'promotional', 'Hello', 'Body', '{{cart_url}}');
  blocked := false; begin insert into email_templates (project_id, user_id, name, kind, subject, body) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Foreign', 'promotional', 's', 'b'); exception when others then blocked := true; end; assert blocked, 'cannot write into another user''s project';

  blocked := false; begin insert into email_campaigns (id, project_id, user_id, name, status, subject, body) values ('e1000000-0000-0000-0000-000000000009', '11111111-0000-0000-0000-00000000000a', auth.uid(), 'Sneaky', 'sent', 's', 'b'); exception when others then blocked := true; end; assert blocked, 'campaigns start as drafts';
  insert into email_campaigns (id, project_id, user_id, name, subject, body, audience) values ('e1000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-00000000000a', auth.uid(), 'Eid sale', 'Eid offer', 'Hello {{customer_name}}', 'all');
  blocked := false; begin update email_campaigns set status = 'scheduled', scheduled_at = now() - interval '1 day' where id = 'e1000000-0000-0000-0000-000000000001'; exception when others then blocked := true; end; assert blocked, 'cannot schedule in the past';
  blocked := false; begin update email_campaigns set status = 'sending' where id = 'e1000000-0000-0000-0000-000000000001'; exception when others then blocked := true; end; assert blocked, 'owner cannot start a campaign directly';
  update email_campaigns set status = 'scheduled', scheduled_at = now() + interval '1 day' where id = 'e1000000-0000-0000-0000-000000000001';
  update email_campaigns set status = 'draft' where id = 'e1000000-0000-0000-0000-000000000001';
  assert (select scheduled_at from email_campaigns where id = 'e1000000-0000-0000-0000-000000000001') is null, 'back to draft clears the schedule';
  blocked := false; begin perform api_key_enc from email_connections; exception when others then blocked := true; end; assert blocked, 'the API key is never readable by the browser';
  blocked := false; begin update email_connections set from_email = 'x@y.test'; exception when others then blocked := true; end; assert blocked, 'connection changes go through the server';
  assert (select count(*) from email_connections) = 1, 'owner sees the connection (without secrets)';
end $$;
reset role;

-- ============ 2. queueing: consent, address, suppression
do $$ declare r jsonb; begin
  r := email_queue_campaign('e1000000-0000-0000-0000-000000000001', array['c1000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000002','c1000000-0000-0000-0000-000000000003','c1000000-0000-0000-0000-000000000004','c1000000-0000-0000-0000-000000000005','c1000000-0000-0000-0000-000000000006','99999999-0000-0000-0000-000000000000']::uuid[]);
  assert (r->>'queued')::int = 2 and (r->>'skipped')::int = 5, 'only subscribed, reachable, unsuppressed people are queued: ' || r;
  assert (select skip_reason from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000002') = 'no_consent', 'not asked is not consent';
  assert (select skip_reason from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000005') = 'no_consent', 'unsubscribed is not consent';
  assert (select skip_reason from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000003') = 'suppressed', 'bounced addresses are suppressed';
  assert (select skip_reason from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000004') = 'no_email', 'no address';
  assert (select status from email_campaigns where id = 'e1000000-0000-0000-0000-000000000001') = 'sending' and (select total_recipients from email_campaigns where id = 'e1000000-0000-0000-0000-000000000001') = 2, 'campaign is sending';
  declare blocked boolean := false; begin begin perform email_queue_campaign('e1000000-0000-0000-0000-000000000001', array['c1000000-0000-0000-0000-000000000001']::uuid[]); exception when others then blocked := true; end; assert blocked, 'a campaign cannot be queued twice'; end;
end $$;
-- the owner can no longer edit a campaign that has started
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean := false; begin begin update email_campaigns set subject = 'changed' where id = 'e1000000-0000-0000-0000-000000000001'; exception when others then blocked := true; end; assert blocked, 'started campaigns are locked'; end $$;
reset role;

-- ============ 3. consent is re-checked at send time
update customers set email_marketing_consent = 'unsubscribed', email_consent_source = 'owner: withdrawn' where id = 'c1000000-0000-0000-0000-000000000001';
do $$ declare n int; begin
  select count(*) into n from email_claim_batch('11111111-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000001', null, 50);
  assert n = 1, 'only the person who still consents is claimed (got ' || n || ')';
  assert (select skip_reason from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000001') = 'consent_withdrawn', 'withdrawn consent stops the message immediately';
  assert (select status from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000006') = 'sending', 'the other message is claimed';
  assert (select count(*) from email_claim_batch('11111111-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000001', null, 50)) = 0, 'a claimed message is not claimed twice';
  assert email_finish_campaigns('11111111-0000-0000-0000-00000000000a') = 0, 'not finished while a message is still sending';
  declare mid uuid := (select id from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000006');
  begin
    perform email_record_result(mid, false, null, 'Eid offer', 'timeout', true);
    assert (select status from message_logs where id = mid) = 'queued', 'a temporary failure is retried';
    perform email_claim_batch('11111111-0000-0000-0000-00000000000a', null, null, 5); perform email_record_result(mid, false, null, 'Eid offer', 'timeout', true);
    perform email_claim_batch('11111111-0000-0000-0000-00000000000a', null, null, 5); perform email_record_result(mid, false, null, 'Eid offer', 'timeout', true);
    assert (select status from message_logs where id = mid) = 'failed' and (select attempts from message_logs where id = mid) = 3, 'gives up after 3 attempts';
  end;
  assert email_finish_campaigns('11111111-0000-0000-0000-00000000000a') = 1, 'campaign finishes when nothing is pending';
  assert (select status from email_campaigns where id = 'e1000000-0000-0000-0000-000000000001') = 'sent', 'and is marked sent';
end $$;

-- ============ 4. provider events
insert into email_campaigns (id, project_id, user_id, name, subject, body) values ('e1000000-0000-0000-0000-000000000002', '11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'Second', 'S', 'B');
update customers set email_marketing_consent = 'subscribed' where id in ('c1000000-0000-0000-0000-000000000001');
do $$ declare mid uuid; mid2 uuid; begin
  perform email_queue_campaign('e1000000-0000-0000-0000-000000000002', array['c1000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000006']::uuid[]);
  perform email_claim_batch('11111111-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000002', null, 50);
  select id into mid from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000001' and campaign_id = 'e1000000-0000-0000-0000-000000000002';
  select id into mid2 from message_logs where customer_id = 'c1000000-0000-0000-0000-000000000006' and campaign_id = 'e1000000-0000-0000-0000-000000000002';
  perform email_record_result(mid, true, 'prov-1', 'S', null, false); perform email_record_result(mid2, true, 'prov-2', 'S', null, false);
  assert email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-1', 'delivered', now(), false) = 'ok';
  perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-1', 'opened', now(), false); perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-1', 'opened', now(), false); perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-1', 'clicked', now(), false);
  assert (select open_count from message_logs where id = mid) = 2 and (select click_count from message_logs where id = mid) = 1 and (select status from message_logs where id = mid) = 'delivered', 'open and click counts';
  assert email_apply_event('11111111-0000-0000-0000-00000000000a', 'nope', 'delivered', now(), false) = 'unknown_message', 'unknown message ignored';
  assert email_apply_event('22222222-0000-0000-0000-00000000000b', 'prov-1', 'delivered', now(), false) = 'unknown_message', 'events cannot cross stores';
  -- permanent bounce suppresses the address everywhere
  perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-2', 'bounced', now(), true);
  assert (select status from message_logs where id = mid2) = 'bounced', 'bounced';
  assert email_suppressed('11111111-0000-0000-0000-00000000000a', 'FIZA@mail.com'), 'a permanent bounce suppresses the address';
  perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-2', 'delivered', now(), false);
  assert (select status from message_logs where id = mid2) = 'bounced', 'a late delivered event never undoes a bounce';
  -- complaint: suppress and withdraw marketing consent
  perform email_apply_event('11111111-0000-0000-0000-00000000000a', 'prov-1', 'complained', now(), false);
  assert (select email_marketing_consent from customers where id = 'c1000000-0000-0000-0000-000000000001') = 'unsubscribed', 'a spam complaint withdraws consent';
  assert exists (select 1 from consent_events where customer_id = 'c1000000-0000-0000-0000-000000000001' and source = 'spam complaint'), 'and is logged';
  assert (email_campaign_stats('e1000000-0000-0000-0000-000000000002')->>'bounced')::int = 1 and (email_campaign_stats('e1000000-0000-0000-0000-000000000002')->>'complained')::int = 1, 'campaign stats';
end $$;

-- ============ 5. transactional: idempotent, no marketing consent needed, suppression still applies
do $$ declare a uuid; b uuid; c uuid; begin
  a := email_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'bilal@mail.com', 'order_completed', 'tx:55:order_completed', '{"order_id":"55"}');
  b := email_queue_tx('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000002', 'bilal@mail.com', 'order_completed', 'tx:55:order_completed', '{"order_id":"55"}');
  assert a is not null and b is null, 'the same order event never queues twice';
  assert (select count(*) from email_claim_batch('11111111-0000-0000-0000-00000000000a', null, 'transactional', 10)) = 1, 'order updates go to people who have not given marketing consent';
  c := email_queue_tx('11111111-0000-0000-0000-00000000000a', null, 'cara@mail.com', 'order_completed', 'tx:56:order_completed', '{}');
  assert (select status from message_logs where id = c) = 'skipped' and (select skip_reason from message_logs where id = c) = 'suppressed', 'suppressed addresses get nothing, not even order updates';
end $$;

-- ============ 6. unsubscribe and cancel
do $$ begin
  assert email_unsubscribe('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000006', 'unsubscribe link') = true, 'fiza unsubscribed';
  assert (select email_marketing_consent from customers where id = 'c1000000-0000-0000-0000-000000000006') = 'unsubscribed' and (select email_consent_source from customers where id = 'c1000000-0000-0000-0000-000000000006') = 'unsubscribe link';
  assert email_unsubscribe('11111111-0000-0000-0000-00000000000a', 'c1000000-0000-0000-0000-000000000006', 'again') = false, 'already unsubscribed: nothing changes';
  assert email_unsubscribe('22222222-0000-0000-0000-00000000000b', 'c1000000-0000-0000-0000-000000000003', 'x') = false, 'a link cannot unsubscribe someone from another store';
end $$;
insert into customers (id, user_id, project_id, source, name, email, email_normalized, email_marketing_consent) values ('c1000000-0000-0000-0000-000000000007', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'manual', 'Gul', 'gul@mail.com', 'gul@mail.com', 'subscribed');
insert into email_campaigns (id, project_id, user_id, name, subject, body) values ('e1000000-0000-0000-0000-000000000003', '11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'Cancel me', 'S', 'B');
do $$ begin
  perform email_queue_campaign('e1000000-0000-0000-0000-000000000003', array['c1000000-0000-0000-0000-000000000007']::uuid[]);
  assert email_cancel_campaign('e1000000-0000-0000-0000-000000000003') = 1, 'cancel stops queued messages';
  assert (select status from email_campaigns where id = 'e1000000-0000-0000-0000-000000000003') = 'cancelled', 'and marks the campaign cancelled';
  assert (select count(*) from email_claim_batch('11111111-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000003', null, 10)) = 0, 'nothing left to send';
end $$;

-- ============ 7. tenant isolation
set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$ declare blocked boolean; begin
  assert (select count(*) from message_logs) = 0 and (select count(*) from email_campaigns) = 0 and (select count(*) from email_templates) = 0 and (select count(*) from email_connections) = 0 and (select count(*) from email_suppressions) = 0, 'B sees none of A''s email data';
  blocked := false; begin insert into message_logs (user_id, project_id, kind, to_address, idempotency_key) values (auth.uid(), '22222222-0000-0000-0000-00000000000b', 'promotional', 'x@y.test', 'forged'); exception when others then blocked := true; end; assert blocked, 'users cannot write the message log';
  blocked := false; begin perform email_queue_campaign('e1000000-0000-0000-0000-000000000002', '{}'); exception when others then blocked := true; end; assert blocked, 'users cannot call the sending functions';
  assert (email_campaign_stats('e1000000-0000-0000-0000-000000000002')->>'sent')::int = 0, 'stats respect row security';
  update email_campaigns set name = 'hacked'; delete from email_templates;
end $$;
reset role;
select count(*) as templates_left from email_templates;
select 'EMAIL TESTS PASSED' as result;
