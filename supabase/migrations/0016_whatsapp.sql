-- 0016: WhatsApp (CRM Phase 5): Meta WhatsApp Cloud API connection, synced templates, order-notification rules, campaigns, message history (both directions).
-- Run once, after 0001-0015. Purely additive.
-- Trust model: the access token, app secret and webhook verify token are encrypted by the server and can never be read back by a browser. Consent, opt-out and the
-- 24-hour customer-service window are re-checked INSIDE the database at the moment of sending. Template text comes from Meta (synced), never invented here.
begin;

create table whatsapp_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null unique references projects(id) on delete cascade,
  provider text not null default 'meta_cloud' check (provider in ('meta_cloud')),
  waba_id text check (waba_id is null or waba_id ~ '^[0-9]{5,25}$'),
  phone_number_id text check (phone_number_id is null or phone_number_id ~ '^[0-9]{5,25}$'),
  display_phone text, verified_name text, quality_rating text,
  access_token_enc text, app_secret_enc text, verify_token_enc text,
  tx_optin_confirmed boolean not null default false,       -- the owner confirms customers agree to WhatsApp order updates (e.g. a checkout opt-in)
  status text not null default 'needs_setup' check (status in ('needs_setup', 'connected', 'needs_attention')),
  status_detail text, last_checked_at timestamptz, templates_synced_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create trigger trg_wa_connections_updated before update on whatsapp_connections for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on whatsapp_connections for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on whatsapp_connections for each row execute function forbid_project_change();

-- Copied from Meta by "Sync templates". Only the server writes here, so status and wording are always Meta's.
create table whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  meta_id text, name text not null check (char_length(name) between 1 and 512), language text not null check (char_length(language) between 2 and 20),
  category text not null default 'UTILITY', status text not null default 'PENDING', rejected_reason text,
  components jsonb not null default '[]'::jsonb, body text not null default '',
  param_count int not null default 0 check (param_count between 0 and 20),
  supported boolean not null default true, unsupported_reason text,   -- templates with media headers or button variables cannot be sent from here yet
  synced_at timestamptz not null default now(),
  unique (project_id, name, language)
);
create index whatsapp_templates_project_idx on whatsapp_templates (project_id, status);

-- Which approved template is sent for which order event, and what fills its {{1}}, {{2}} ... (each entry may use variables such as {{customer_name}}).
create table whatsapp_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  event text not null check (event in ('order_received', 'order_processing', 'order_completed', 'order_cancelled', 'refund_issued', 'shipping_update')),
  template_id uuid not null references whatsapp_templates(id) on delete cascade,
  params jsonb not null default '[]'::jsonb check (jsonb_typeof(params) = 'array' and jsonb_array_length(params) <= 20),
  enabled boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (project_id, event)
);
create trigger trg_wa_rules_updated before update on whatsapp_rules for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on whatsapp_rules for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on whatsapp_rules for each row execute function forbid_project_change();
create trigger chk_project_template before insert or update on whatsapp_rules for each row execute function enforce_same_project('template_id:whatsapp_templates');

create table whatsapp_campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  template_id uuid references whatsapp_templates(id) on delete set null,
  params jsonb not null default '[]'::jsonb check (jsonb_typeof(params) = 'array' and jsonb_array_length(params) <= 20),
  audience text not null default 'all' check (char_length(audience) <= 60),
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed')),
  scheduled_at timestamptz, queued_at timestamptz, finished_at timestamptz, total_recipients int not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index whatsapp_campaigns_project_idx on whatsapp_campaigns (project_id, created_at desc);
create trigger trg_wa_campaigns_updated before update on whatsapp_campaigns for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on whatsapp_campaigns for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on whatsapp_campaigns for each row execute function forbid_project_change();
create trigger chk_project_template before insert or update on whatsapp_campaigns for each row execute function enforce_same_project('template_id:whatsapp_templates');

create or replace function protect_wa_campaign() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.queued_at is not null or new.finished_at is not null or new.total_recipients <> 0 then raise exception 'New campaigns start as drafts' using errcode = '42501'; end if;
    return new;
  end if;
  if old.status not in ('draft', 'scheduled') then raise exception 'A campaign that has started cannot be edited' using errcode = '42501'; end if;
  if new.status not in ('draft', 'scheduled') or new.queued_at is distinct from old.queued_at or new.finished_at is distinct from old.finished_at or new.total_recipients <> old.total_recipients then
    raise exception 'Only the server can start or finish a campaign' using errcode = '42501'; end if;
  if new.status = 'scheduled' and (new.scheduled_at is null or new.scheduled_at < now() - interval '1 minute') then raise exception 'Choose a time in the future' using errcode = '23514'; end if;
  if new.status = 'draft' then new.scheduled_at := null; end if;
  return new;
end $$;
create trigger aa_protect_wa_campaign before insert or update on whatsapp_campaigns for each row execute function protect_wa_campaign();

-- Every WhatsApp message, both directions. Outbound kinds: transactional (order updates), promotional (campaigns), service (a reply inside the 24-hour window).
create table whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  kind text not null check (kind in ('transactional', 'promotional', 'service', 'inbound')),
  customer_id uuid references customers(id) on delete set null,
  campaign_id uuid references whatsapp_campaigns(id) on delete set null,
  template_id uuid references whatsapp_templates(id) on delete set null,
  event text, phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  msg_type text not null default 'text', body text not null default '' check (char_length(body) <= 4096),
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped', 'received')),
  skip_reason text, provider text not null default 'meta_cloud', provider_id text, attempts int not null default 0,
  error_code text, error text, vars jsonb not null default '{}'::jsonb,
  idempotency_key text not null check (char_length(idempotency_key) between 3 and 200),
  occurred_at timestamptz not null default now(), sent_at timestamptz, delivered_at timestamptz, read_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (project_id, idempotency_key)
);
create index whatsapp_messages_campaign_idx on whatsapp_messages (campaign_id, status);
create index whatsapp_messages_queue_idx on whatsapp_messages (project_id, status, created_at) where status in ('queued', 'sending');
create index whatsapp_messages_provider_idx on whatsapp_messages (provider_id) where provider_id is not null;
create index whatsapp_messages_customer_idx on whatsapp_messages (customer_id, occurred_at desc) where customer_id is not null;
create index whatsapp_messages_phone_idx on whatsapp_messages (project_id, phone, occurred_at desc);
create trigger trg_wa_messages_updated before update on whatsapp_messages for each row execute function set_updated_at();

alter table whatsapp_connections enable row level security;
alter table whatsapp_templates enable row level security;
alter table whatsapp_rules enable row level security;
alter table whatsapp_campaigns enable row level security;
alter table whatsapp_messages enable row level security;
create policy wa_connections_read on whatsapp_connections for select using (user_id = auth.uid());
create policy wa_templates_read on whatsapp_templates for select using (user_id = auth.uid());
create policy wa_rules_owner on whatsapp_rules for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy wa_campaigns_owner on whatsapp_campaigns for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy wa_messages_read on whatsapp_messages for select using (user_id = auth.uid());
revoke all on whatsapp_connections, whatsapp_templates, whatsapp_rules, whatsapp_campaigns, whatsapp_messages from anon, authenticated;
grant select (id, project_id, provider, waba_id, phone_number_id, display_phone, verified_name, quality_rating, tx_optin_confirmed, status, status_detail, last_checked_at, templates_synced_at, created_at, updated_at)
  on whatsapp_connections to authenticated;                                  -- never the token, secret or verify token
grant select on whatsapp_templates, whatsapp_messages to authenticated;
grant select, insert, update, delete on whatsapp_rules, whatsapp_campaigns to authenticated;
grant all on whatsapp_connections, whatsapp_templates, whatsapp_rules, whatsapp_campaigns, whatsapp_messages to service_role;

-- ===== helpers (server only)
-- Who may receive a business-started message of this kind. Promotional: only 'subscribed'. Order updates: never 'unsubscribed'; 'unknown' only when the owner confirmed an opt-in.
create or replace function wa_allowed(p_kind text, p_consent text, p_attested boolean) returns boolean language sql immutable as $$
  select case when p_kind = 'promotional' then p_consent = 'subscribed'
              when p_kind = 'transactional' then p_consent = 'subscribed' or (p_consent = 'unknown' and coalesce(p_attested, false))
              else false end;
$$;
create or replace function wa_window_open(p_project uuid, p_phone text) returns boolean language sql stable as $$
  select exists (select 1 from whatsapp_messages where project_id = p_project and phone = p_phone and direction = 'in' and occurred_at > now() - interval '24 hours');
$$;

create or replace function wa_queue_campaign(p_campaign uuid, p_customers uuid[]) returns jsonb language plpgsql as $$
declare c whatsapp_campaigns; t whatsapp_templates; cu record; cid uuid; reason text; ph text; queued int := 0; skipped int := 0;
begin
  select * into c from whatsapp_campaigns where whatsapp_campaigns.id = p_campaign for update;
  if c.id is null then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  if c.status not in ('draft', 'scheduled') then raise exception 'This campaign has already been sent or is sending' using errcode = '23514'; end if;
  select * into t from whatsapp_templates where whatsapp_templates.id = c.template_id;
  if t.id is null then raise exception 'Choose a template first' using errcode = '23514'; end if;
  if t.status <> 'APPROVED' or not t.supported then raise exception 'This template is not approved by WhatsApp' using errcode = '23514'; end if;
  if t.category = 'AUTHENTICATION' then raise exception 'Authentication templates cannot be used for campaigns' using errcode = '23514'; end if;
  if jsonb_array_length(c.params) <> t.param_count then raise exception 'Fill in every template variable' using errcode = '23514'; end if;
  foreach cid in array coalesce(p_customers, '{}') loop
    select * into cu from customers where customers.id = cid and project_id = c.project_id and deleted_at is null;
    ph := coalesce(cu.whatsapp_phone, cu.phone_normalized);
    reason := case when cu.id is null then 'unknown_customer' when ph is null then 'no_phone' when cu.whatsapp_marketing_consent <> 'subscribed' then 'no_consent' end;
    insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, campaign_id, template_id, phone, status, skip_reason, idempotency_key)
    values (c.user_id, c.project_id, 'out', 'promotional', cu.id, c.id, c.template_id, coalesce(ph, '+10000000000'), case when reason is null then 'queued' else 'skipped' end, reason, 'c:' || c.id || ':' || cid)
    on conflict (project_id, idempotency_key) do nothing;
    if reason is null then queued := queued + 1; else skipped := skipped + 1; end if;
  end loop;
  update whatsapp_campaigns set status = case when queued = 0 then 'sent' else 'sending' end, queued_at = now(), total_recipients = queued, finished_at = case when queued = 0 then now() end where whatsapp_campaigns.id = c.id;
  return jsonb_build_object('queued', queued, 'skipped', skipped);
end $$;

-- One order notification. The key makes it idempotent. Skipped (and recorded) when there is no phone or no permission.
create or replace function wa_queue_tx(p_project uuid, p_customer uuid, p_phone text, p_event text, p_template uuid, p_key text, p_vars jsonb) returns uuid language plpgsql as $$
declare v_user uuid; v_id uuid; cu customers; ph text; reason text; attested boolean;
begin
  select user_id into v_user from projects where id = p_project;
  if v_user is null then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p_customer is not null then select * into cu from customers where customers.id = p_customer and project_id = p_project; end if;
  ph := coalesce(cu.whatsapp_phone, cu.phone_normalized, nullif(p_phone, ''));
  select tx_optin_confirmed into attested from whatsapp_connections where project_id = p_project;
  reason := case when ph is null or ph !~ '^\+[1-9][0-9]{7,14}$' then 'no_phone' when cu.id is null then 'unknown_customer' when not wa_allowed('transactional', cu.whatsapp_marketing_consent, attested) then 'no_permission' end;
  insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, template_id, event, phone, status, skip_reason, idempotency_key, vars)
  values (v_user, p_project, 'out', 'transactional', cu.id, p_template, p_event, coalesce(case when ph ~ '^\+[1-9][0-9]{7,14}$' then ph end, '+10000000000'), case when reason is null then 'queued' else 'skipped' end, reason, left(p_key, 200), coalesce(p_vars, '{}'::jsonb))
  on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  return v_id;
end $$;

-- A free-text reply to a customer who wrote to us. Only inside WhatsApp's 24-hour window, never to someone who opted out.
create or replace function wa_queue_reply(p_project uuid, p_customer uuid, p_body text, p_key text) returns uuid language plpgsql as $$
declare v_user uuid; v_id uuid; cu customers; ph text;
begin
  select user_id into v_user from projects where id = p_project;
  select * into cu from customers where customers.id = p_customer and project_id = p_project and deleted_at is null;
  if v_user is null or cu.id is null then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  ph := coalesce(cu.whatsapp_phone, cu.phone_normalized);
  if ph is null then raise exception 'This customer has no phone number' using errcode = '23514'; end if;
  if cu.whatsapp_marketing_consent = 'unsubscribed' then raise exception 'This customer opted out of WhatsApp messages' using errcode = '23514'; end if;
  if not wa_window_open(p_project, ph) then raise exception 'WhatsApp only allows free replies within 24 hours of the customer''s last message. Send an approved template instead.' using errcode = '23514'; end if;
  if btrim(coalesce(p_body, '')) = '' or char_length(p_body) > 4096 then raise exception 'Write a message (up to 4096 characters)' using errcode = '23514'; end if;
  insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, phone, body, status, idempotency_key)
  values (v_user, p_project, 'out', 'service', cu.id, ph, p_body, 'queued', left(p_key, 200)) on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  return v_id;
end $$;

-- Claim queued messages. Permission, template approval and the service window are re-checked right now.
create or replace function wa_claim_batch(p_project uuid, p_campaign uuid, p_kind text, p_limit int)
returns table (id uuid, kind text, customer_id uuid, phone text, event text, vars jsonb, campaign_id uuid, template_id uuid, body text, customer_name text) language plpgsql as $$
declare r whatsapp_messages; cu customers; t whatsapp_templates; reason text; attested boolean;
begin
  -- WhatsApp has no idempotency key, so a message stuck in 'sending' (the server stopped mid-send) is NOT sent again: it may already have reached the customer.
  update whatsapp_messages set status = 'failed', error = 'The send was interrupted, so it was not repeated (it may have been delivered).' where project_id = p_project and direction = 'out' and status = 'sending' and updated_at < now() - interval '10 minutes';
  select tx_optin_confirmed into attested from whatsapp_connections where project_id = p_project;
  for r in select * from whatsapp_messages m where m.project_id = p_project and m.direction = 'out' and m.status = 'queued' and (p_campaign is null or m.campaign_id = p_campaign) and (p_kind is null or m.kind = p_kind)
           order by m.created_at limit greatest(1, least(coalesce(p_limit, 50), 100)) for update skip locked loop
    cu := null; t := null; reason := null;
    if r.customer_id is not null then select * into cu from customers where customers.id = r.customer_id; end if;
    if r.template_id is not null then select * into t from whatsapp_templates where whatsapp_templates.id = r.template_id; end if;
    if cu.id is null or cu.deleted_at is not null then reason := 'unknown_customer';
    elsif cu.whatsapp_marketing_consent = 'unsubscribed' then reason := 'consent_withdrawn';
    elsif r.kind = 'service' then if not wa_window_open(p_project, r.phone) then reason := 'window_closed'; end if;
    elsif not wa_allowed(r.kind, cu.whatsapp_marketing_consent, attested) then reason := case when r.kind = 'promotional' then 'consent_withdrawn' else 'no_permission' end;
    elsif t.id is null or t.status <> 'APPROVED' or not t.supported then reason := 'template_not_approved'; end if;
    if reason is not null then update whatsapp_messages set status = 'skipped', skip_reason = reason where whatsapp_messages.id = r.id; continue; end if;
    update whatsapp_messages set status = 'sending', attempts = attempts + 1 where whatsapp_messages.id = r.id;
    id := r.id; kind := r.kind; customer_id := r.customer_id; phone := r.phone; event := r.event; vars := r.vars; campaign_id := r.campaign_id; template_id := r.template_id; body := r.body; customer_name := cu.name;
    return next;
  end loop;
end $$;

create or replace function wa_record_result(p_id uuid, p_ok boolean, p_provider_id text, p_body text, p_error_code text, p_error text, p_retry boolean) returns void language plpgsql as $$
begin
  if p_ok then update whatsapp_messages set status = 'sent', provider_id = p_provider_id, body = left(coalesce(p_body, body), 4096), sent_at = now(), error = null, error_code = null where id = p_id and status = 'sending';
  else update whatsapp_messages set status = case when p_retry and attempts < 3 then 'queued' else 'failed' end, error = left(p_error, 300), error_code = left(p_error_code, 20), body = left(coalesce(p_body, body), 4096) where id = p_id and status = 'sending'; end if;
end $$;

-- Delivery status from Meta. Only moves forward (sent, delivered, read); a failure never overwrites delivered/read. Error 131050 means the person stopped receiving
-- marketing from this business: marketing consent is withdrawn so the next campaign skips them.
create or replace function wa_apply_status(p_project uuid, p_provider_id text, p_status text, p_at timestamptz, p_error_code text, p_error text) returns text language plpgsql as $$
declare m whatsapp_messages;
begin
  select * into m from whatsapp_messages where project_id = p_project and provider_id = p_provider_id and direction = 'out';
  if m.id is null then return 'unknown_message'; end if;
  if p_status = 'sent' then update whatsapp_messages set status = 'sent', sent_at = coalesce(sent_at, p_at) where id = m.id and status in ('sending');
  elsif p_status = 'delivered' then update whatsapp_messages set status = 'delivered', delivered_at = coalesce(delivered_at, p_at), sent_at = coalesce(sent_at, p_at) where id = m.id and status in ('sending', 'sent');
  elsif p_status = 'read' then update whatsapp_messages set status = 'read', read_at = coalesce(read_at, p_at), delivered_at = coalesce(delivered_at, p_at), sent_at = coalesce(sent_at, p_at) where id = m.id and status in ('sending', 'sent', 'delivered');
  elsif p_status = 'failed' then
    update whatsapp_messages set status = 'failed', error_code = left(p_error_code, 20), error = left(coalesce(p_error, 'WhatsApp could not deliver this message'), 300) where id = m.id and status in ('sending', 'sent');
    if p_error_code = '131050' and m.customer_id is not null then
      update customers set whatsapp_marketing_consent = 'unsubscribed', whatsapp_consent_source = 'opted out in WhatsApp' where id = m.customer_id and whatsapp_marketing_consent <> 'unsubscribed'; end if;
  else return 'ignored'; end if;
  return 'ok';
end $$;

-- A message from a customer. Stored in the history; a plain STOP-type reply withdraws WhatsApp consent. Never grants consent.
create or replace function wa_record_inbound(p_project uuid, p_provider_id text, p_phone text, p_body text, p_type text, p_at timestamptz) returns jsonb language plpgsql as $$
declare v_user uuid; cu customers; v_id uuid; v_out boolean := false;
begin
  select user_id into v_user from projects where id = p_project;
  if v_user is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then return jsonb_build_object('stored', false); end if;
  select * into cu from customers where project_id = p_project and deleted_at is null and (whatsapp_phone = p_phone or phone_normalized = p_phone) order by (whatsapp_phone = p_phone) desc, created_at limit 1;
  insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, phone, msg_type, body, status, provider_id, idempotency_key, occurred_at)
  values (v_user, p_project, 'in', 'inbound', cu.id, p_phone, left(coalesce(p_type, 'text'), 30), left(coalesce(p_body, ''), 4096), 'received', p_provider_id, 'in:' || left(p_provider_id, 190), coalesce(p_at, now()))
  on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  if v_id is null then return jsonb_build_object('stored', false, 'duplicate', true); end if;
  if cu.id is not null and lower(btrim(coalesce(p_body, ''))) in ('stop', 'stop all', 'unsubscribe', 'cancel', 'end', 'quit', 'optout', 'opt out') then
    update customers set whatsapp_marketing_consent = 'unsubscribed', whatsapp_consent_source = 'WhatsApp STOP reply' where id = cu.id and whatsapp_marketing_consent <> 'unsubscribed';
    v_out := true;
  end if;
  return jsonb_build_object('stored', true, 'customer_id', cu.id, 'opted_out', v_out);
end $$;

create or replace function wa_cancel_campaign(p_campaign uuid) returns int language plpgsql as $$
declare n int;
begin
  update whatsapp_messages set status = 'skipped', skip_reason = 'campaign_cancelled' where campaign_id = p_campaign and status = 'queued';
  get diagnostics n = row_count;
  update whatsapp_campaigns set status = 'cancelled', finished_at = now() where id = p_campaign and status in ('draft', 'scheduled', 'sending');
  return n;
end $$;
create or replace function wa_finish_campaigns(p_project uuid) returns int language plpgsql as $$
declare n int;
begin
  update whatsapp_campaigns c set status = 'sent', finished_at = now() where c.project_id = p_project and c.status = 'sending'
     and not exists (select 1 from whatsapp_messages m where m.campaign_id = c.id and m.status in ('queued', 'sending'));
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function wa_campaign_stats(p_campaign uuid) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'queued', count(*) filter (where status in ('queued', 'sending')), 'sent', count(*) filter (where status in ('sent', 'delivered', 'read')),
    'delivered', count(*) filter (where status in ('delivered', 'read')), 'read', count(*) filter (where status = 'read'),
    'failed', count(*) filter (where status = 'failed'), 'skipped', count(*) filter (where status = 'skipped'))
  from whatsapp_messages where campaign_id = p_campaign;
$$;

revoke all on function wa_allowed(text, text, boolean), wa_window_open(uuid, text), wa_queue_campaign(uuid, uuid[]), wa_queue_tx(uuid, uuid, text, text, uuid, text, jsonb), wa_queue_reply(uuid, uuid, text, text),
  wa_claim_batch(uuid, uuid, text, int), wa_record_result(uuid, boolean, text, text, text, text, boolean), wa_apply_status(uuid, text, text, timestamptz, text, text),
  wa_record_inbound(uuid, text, text, text, text, timestamptz), wa_cancel_campaign(uuid), wa_finish_campaigns(uuid) from public, anon, authenticated;
grant execute on function wa_allowed(text, text, boolean), wa_window_open(uuid, text), wa_queue_campaign(uuid, uuid[]), wa_queue_tx(uuid, uuid, text, text, uuid, text, jsonb), wa_queue_reply(uuid, uuid, text, text),
  wa_claim_batch(uuid, uuid, text, int), wa_record_result(uuid, boolean, text, text, text, text, boolean), wa_apply_status(uuid, text, text, timestamptz, text, text),
  wa_record_inbound(uuid, text, text, text, text, timestamptz), wa_cancel_campaign(uuid), wa_finish_campaigns(uuid) to service_role;
revoke all on function wa_campaign_stats(uuid) from public, anon;
grant execute on function wa_campaign_stats(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
