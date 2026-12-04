-- Spin and win (schema 0001-0022): winners become customers, one win per plugin spin, reminders only when allowed and when nobody ordered, tenant isolation.  psql -f test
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
\i tests/api/after-migrations.sql
\i supabase/migrations/0020_spin_wheel.sql
\i supabase/migrations/0021_spin_reset.sql
\i supabase/migrations/0022_spin_record_always.sql
\i tests/api/after-migrations.sql

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@x.test', '{"full_name":"A"}'), ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@x.test', '{"full_name":"B"}');
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
insert into projects (id, user_id, name, currency, timezone) values ('11111111-0000-0000-0000-00000000000a', auth.uid(), 'Shop A', 'PKR', 'Asia/Karachi');
reset role; set role authenticated; set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
insert into projects (id, user_id, name, currency, timezone) values ('22222222-0000-0000-0000-00000000000b', auth.uid(), 'Shop B', 'PKR', 'Asia/Karachi');
reset role;
insert into integrations (id, user_id, project_id, provider, display_name, external_account_id) values ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'woocommerce', 'Shop A store', 'a.example');
insert into whatsapp_templates (id, user_id, project_id, name, language, category, status, body, param_count, buttons) values
  ('d1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'win_reminder', 'en', 'MARKETING', 'APPROVED', 'Hi {{1}}, your {{2}}: {{3}}', 3, '[]'),
  ('d1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', 'gift_reminder', 'en', 'MARKETING', 'APPROVED', 'Hi {{1}}, your gift {{2}}', 2, '[]'),
  ('d2000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', '22222222-0000-0000-0000-00000000000b', 'other', 'en', 'MARKETING', 'APPROVED', 'x', 0, '[]');

-- ============ 1. nothing is recorded before the plugin is set up (no secret yet)
do $$ declare r jsonb; begin
  r := spin_record('11111111-0000-0000-0000-00000000000a', '1', '+923001234567', '10% OFF', 'discount', 10, 'DAHAB-AAA', now() + interval '3 days', 'https://shop.test/', now());
  assert not (r->>'recorded')::boolean and r->>'reason' = 'off', 'off by default: ' || r;
  assert (select count(*) from customers) = 0, 'and no customer is created';
end $$;
insert into spin_settings (project_id, user_id, enabled, delay_minutes, template_id, params, gift_template_id, gift_params, consent_attested)
values ('11111111-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', true, 120, 'd1000000-0000-0000-0000-000000000001', '{{customer_name},{prize},{coupon_code}}', 'd1000000-0000-0000-0000-000000000002', '{{customer_name},{prize}}', true);

-- ============ 2. a win becomes a customer with a recorded consent; a repeat delivery changes nothing
do $$ declare r jsonb; c uuid; begin
  r := spin_record('11111111-0000-0000-0000-00000000000a', '1', '+923001234567', '10% OFF', 'discount', 10, 'DAHAB-AAA', now() + interval '3 days', 'https://shop.test/', now());
  assert (r->>'recorded')::boolean and r->>'status' = 'waiting', 'recorded and waiting: ' || r;
  select id into c from customers where phone_normalized = '+923001234567';
  assert c is not null, 'the number became a customer';
  assert (select whatsapp_marketing_consent from customers where id = c) = 'subscribed' and (select whatsapp_consent_source from customers where id = c) = 'spin_wheel', 'consent is recorded with its source';
  assert (select count(*) from consent_events where customer_id = c and channel = 'whatsapp' and status = 'subscribed') = 1, 'and logged';
  assert (select remind_at from spin_wins where external_id = '1') between now() + interval '119 minutes' and now() + interval '121 minutes', 'the reminder is due after the delay';
  r := spin_record('11111111-0000-0000-0000-00000000000a', '1', '+923001234567', '10% OFF', 'discount', 10, 'DAHAB-AAA', null, null, now());
  assert not (r->>'recorded')::boolean and r->>'reason' = 'duplicate', 'the same spin is never recorded twice: ' || r;
  r := spin_record('11111111-0000-0000-0000-00000000000a', '2', '+923001234567', 'Free shipping', 'shipping', null, null, null, null, now());
  assert (r->>'recorded')::boolean, 'a second win by the same person';
  assert (select count(*) from customers) = 1, 'is the same customer (no duplicate person)';
end $$;

-- ============ 3. not yet due: wait. due: send with what the message needs
do $$ declare r jsonb; w uuid; begin
  select id into w from spin_wins where external_id = '1';
  assert spin_prepare(w)->>'action' = 'wait', 'not due yet';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  r := spin_prepare(w);
  assert r->>'action' = 'send' and r->>'coupon_code' = 'DAHAB-AAA' and r->>'template_id' = 'd1000000-0000-0000-0000-000000000001' and r->>'prize_name' = '10% OFF', 'ready to send: ' || r;
  assert (select count(*) from jsonb_array_elements_text(r->'params')) = 3, 'with the discount template variables';
  assert spin_mark(w, 'sent', 'Reminder queued'), 'marked as sent';
  assert not spin_mark(w, 'failed', 'again'), 'a sent win cannot be changed again';
  assert spin_prepare(w)->>'action' = 'none', 'and is never sent twice';
end $$;

-- ============ 4. a gift prize uses the gift template
do $$ declare r jsonb; w uuid; begin
  perform spin_record('11111111-0000-0000-0000-00000000000a', '3', '+923005555555', 'Buy 2 get 1 free', 'gift', null, 'DAHAB-GIFT', now() + interval '3 days', null, now());
  select id into w from spin_wins where external_id = '3';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  r := spin_prepare(w);
  assert r->>'action' = 'send' and r->>'template_id' = 'd1000000-0000-0000-0000-000000000002', 'the gift template is used: ' || r;
end $$;

-- ============ 5. nobody is reminded after ordering
do $$ declare r jsonb; w uuid; c uuid; begin
  perform spin_record('11111111-0000-0000-0000-00000000000a', '4', '+923006666666', '15% OFF', 'discount', 15, 'DAHAB-BBB', now() + interval '3 days', null, now());
  select id, customer_id into w, c from spin_wins where external_id = '4';
  insert into orders (user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#10', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w10', c);
  assert spin_order_placed('11111111-0000-0000-0000-00000000000a', 'w10') = 1, 'the order closes the win';
  assert (select status from spin_wins where id = w) = 'converted', 'as converted';
  -- a win that was reminded and then ordered is "recovered"
  perform spin_record('11111111-0000-0000-0000-00000000000a', '5', '+923007777777', '5% OFF', 'discount', 5, 'DAHAB-CCC', now() + interval '3 days', null, now());
  select id, customer_id into w, c from spin_wins where external_id = '5';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w; perform spin_prepare(w); perform spin_mark(w, 'sent', 'ok');
  insert into orders (user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#11', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w11', c);
  perform spin_order_placed('11111111-0000-0000-0000-00000000000a', 'w11');
  assert (select status from spin_wins where id = w) = 'recovered', 'a reminded win that orders is recovered';
  -- an order already in place when the reminder falls due also stops it
  perform spin_record('11111111-0000-0000-0000-00000000000a', '6', '+923008888888', '5% OFF', 'discount', 5, 'DAHAB-DDD', now() + interval '3 days', null, now());
  select id, customer_id into w, c from spin_wins where external_id = '6';
  insert into orders (user_id, project_id, order_ref, order_date, status, payment_status, source, integration_id, external_id, customer_id) values ('aaaaaaaa-0000-0000-0000-00000000000a', '11111111-0000-0000-0000-00000000000a', '#12', current_date, 'pending', 'unpaid', 'woocommerce', 'c0000000-0000-0000-0000-00000000000a', 'w12', c);
  update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  assert spin_prepare(w)->>'action' = 'converted', 'the check is repeated at send time';
end $$;

-- ============ 6. expiry, age, opt-out and missing permission
do $$ declare r jsonb; w uuid; begin
  perform spin_record('11111111-0000-0000-0000-00000000000a', '7', '+923009000001', '5% OFF', 'discount', 5, 'DAHAB-EEE', now() + interval '3 days', null, now());
  select id into w from spin_wins where external_id = '7';
  update spin_wins set remind_at = now() - interval '1 minute', expires_at = now() - interval '1 second' where id = w;
  assert spin_prepare(w)->>'action' = 'expired', 'an expired prize is never reminded';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '8', '+923009000002', '5% OFF', 'discount', 5, 'DAHAB-FFF', now() + interval '3 days', null, now() - interval '5 days');
  select id into w from spin_wins where external_id = '8';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  assert spin_prepare(w)->>'action' = 'expired', 'a win older than the limit is not reminded (for example after downtime)';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '9', '+923009000003', '5% OFF', 'discount', 5, 'DAHAB-GGG', now() + interval '1 hour', null, now());
  assert (select status from spin_wins where external_id = '9') = 'skipped', 'a prize that expires before the reminder is due is skipped';
  update customers set whatsapp_marketing_consent = 'unsubscribed' where phone_normalized = '+923009000002';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '10', '+923009000002', '5% OFF', 'discount', 5, 'DAHAB-HHH', now() + interval '3 days', null, now());
  assert (select status from spin_wins where external_id = '10') = 'skipped' and (select detail from spin_wins where external_id = '10') like '%opted out%', 'someone who opted out is never messaged';
  assert (select whatsapp_marketing_consent from customers where phone_normalized = '+923009000002') = 'unsubscribed', 'and their opt-out is never overwritten';
  update spin_settings set consent_attested = false where project_id = '11111111-0000-0000-0000-00000000000a';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '11', '+923009000004', '5% OFF', 'discount', 5, 'DAHAB-III', now() + interval '3 days', null, now());
  assert (select status from spin_wins where external_id = '11') = 'skipped' and (select whatsapp_marketing_consent from customers where phone_normalized = '+923009000004') = 'unknown', 'without the owner confirming the popup consent nobody is subscribed';
  update spin_settings set consent_attested = true, template_id = null, gift_template_id = null where project_id = '11111111-0000-0000-0000-00000000000a';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '12', '+923009000005', '5% OFF', 'discount', 5, 'DAHAB-JJJ', now() + interval '3 days', null, now());
  select id into w from spin_wins where external_id = '12'; update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  assert spin_prepare(w)->>'action' = 'failed', 'no template chosen is reported, not silently dropped';
  update spin_settings set enabled = false where project_id = '11111111-0000-0000-0000-00000000000a';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '13', '+923009000006', '5% OFF', 'discount', 5, 'DAHAB-KKK', null, null, now());
  assert (select status from spin_wins where external_id = '13') = 'skipped' and (select detail from spin_wins where external_id = '13') like '%switched off%', 'switched off: still listed, never messaged';
  assert (select whatsapp_marketing_consent from customers where phone_normalized = '+923009000006') = 'unknown', 'and nobody is subscribed while it is off';
end $$;

-- ============ 6b. reset a win: back to waiting, optionally with a corrected code; only the owner; never after an order; at most 3 times
do $$ declare w uuid; r jsonb; i int; begin
  update spin_settings set enabled = true, consent_attested = true, template_id = (select id from whatsapp_templates where project_id = '11111111-0000-0000-0000-00000000000a' order by id limit 1), params = '{}' where project_id = '11111111-0000-0000-0000-00000000000a';
  perform spin_record('11111111-0000-0000-0000-00000000000a', '20', '+923009000020', '10% OFF', 'discount', 10, 'OLDCODE', now() + interval '3 days', null, now());
  select id into w from spin_wins where external_id = '20';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w; perform spin_prepare(w); perform spin_mark(w, 'sent', 'ok');
  assert (select status from spin_wins where id = w) = 'sent';
  assert spin_reset(w, 'bbbbbbbb-0000-0000-0000-00000000000b', null, null, false, 0)->>'reason' = 'not_found', 'only the owner can reset';
  r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', ' NEWCODE ', null, false, 0);
  assert (r->>'ok')::boolean and (r->>'reset_count')::int = 1, 'reset works on a reminded win';
  assert (select status from spin_wins where id = w) = 'waiting' and (select reminded_at from spin_wins where id = w) is null and (select coupon_code from spin_wins where id = w) = 'NEWCODE', 'back to waiting with the new code';
  assert (select expires_at from spin_wins where id = w) is not null, 'the expiry is kept when not changed';
  r := spin_prepare(w); assert r->>'action' = 'send' and r->>'coupon_code' = 'NEWCODE' and (r->>'reset_count')::int = 1, 'the next reminder uses the new code and its own reset number';
  perform spin_mark(w, 'sent', 'ok');
  r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', null, null, true, 30);
  assert (select expires_at from spin_wins where id = w) is null and (select remind_at from spin_wins where id = w) > now() + interval '25 minutes', 'the expiry can be removed and the reminder delayed';
  perform spin_mark(w, 'failed', 'x'); r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', null, null, false, 0); assert (r->>'ok')::boolean and (r->>'reset_count')::int = 3;
  perform spin_mark(w, 'sent', 'x'); r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', null, null, false, 0); assert r->>'reason' = 'limit', 'a fourth reset is refused';
  select id into w from spin_wins where external_id = '4';
  assert spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', null, null, false, 0)->>'reason' = 'ordered', 'a win that led to an order is final';
  -- editing a win that is still waiting changes the code but not its reminder time
  perform spin_record('11111111-0000-0000-0000-00000000000a', '22', '+923009000022', '10% OFF', 'discount', 10, 'KEEP', now() + interval '3 days', null, now());
  select id into w from spin_wins where external_id = '22';
  r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', 'EDITED', null, false, null);
  assert (select coupon_code from spin_wins where id = w) = 'EDITED' and (select remind_at from spin_wins where id = w) > now() + interval '60 minutes' and (select reset_count from spin_wins where id = w) = 0, 'editing keeps the schedule and is not counted as a reset';
  -- a win older than "never remind after" expires; after a reset it is reminded
  perform spin_record('11111111-0000-0000-0000-00000000000a', '21', '+923009000021', '10% OFF', 'discount', 10, 'OLD2', now() + interval '3 days', null, now() - interval '5 days');
  select id into w from spin_wins where external_id = '21';
  update spin_wins set remind_at = now() - interval '1 minute' where id = w;
  assert spin_prepare(w)->>'action' = 'expired', 'too old';
  r := spin_reset(w, 'aaaaaaaa-0000-0000-0000-00000000000a', null, null, false, 0); assert (r->>'ok')::boolean;
  assert spin_prepare(w)->>'action' = 'send', 'a reset win is not instantly expired again';
  update spin_settings set enabled = false, template_id = null where project_id = '11111111-0000-0000-0000-00000000000a';
end $$;

-- ============ 7. tenant isolation and the secret
insert into spin_settings (project_id, user_id, enabled, secret_enc, secret_set) values ('22222222-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-00000000000b', true, 'ENCRYPTED-B', true);
update spin_settings set secret_enc = 'ENCRYPTED-A', secret_set = true where project_id = '11111111-0000-0000-0000-00000000000a';
set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$ declare blocked boolean; begin
  assert (select count(*) from spin_settings) = 1 and (select count(*) from spin_wins where project_id = '22222222-0000-0000-0000-00000000000b') = 0, 'an owner sees only their own';
  assert (select count(*) from spin_wins) > 0, 'and can read their wins';
  blocked := false; begin perform spin_reset((select id from spin_wins limit 1), auth.uid(), null, null, false, 0); exception when others then blocked := true; end; assert blocked, 'reset is not callable from the browser';
  assert (select secret_set from spin_settings) , 'the owner can see that a secret exists';
  blocked := false; begin perform secret_enc from spin_settings; exception when others then blocked := true; end; assert blocked, 'but never the encrypted secret itself';
  blocked := false; begin insert into spin_wins (user_id, project_id, external_id, phone, prize_name, remind_at) values (auth.uid(), '11111111-0000-0000-0000-00000000000a', 'x', '+923001112222', 'x', now()); exception when others then blocked := true; end; assert blocked, 'wins cannot be forged from the browser';
  blocked := false; begin update spin_settings set enabled = true; exception when others then blocked := true; end; assert blocked, 'settings are changed only through the server';
  blocked := false; begin perform spin_record('11111111-0000-0000-0000-00000000000a', 'z', '+923001112222', 'x', 'discount', 1, null, null, null, now()); exception when others then blocked := true; end; assert blocked, 'the recording function is not callable from the browser';
end $$;
reset role;
select 'SPIN TESTS PASSED' as result;
