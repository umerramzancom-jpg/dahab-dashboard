-- 0015: email (CRM Phase 4): provider connection, templates, campaigns, message log, suppressions. Run once, after 0001-0014. Purely additive.
-- Trust model: the API key and webhook secret are encrypted by the server and can never be read back by a browser. Promotional email is re-checked against
-- consent and suppression at the moment of sending (inside the database), so withdrawing consent or a bounce stops the next message immediately.
begin;

create table email_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null unique references projects(id) on delete cascade,
  provider text not null default 'resend' check (provider in ('resend')),
  from_email text check (from_email is null or from_email ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  from_name text check (from_name is null or char_length(from_name) between 1 and 80),
  reply_to text check (reply_to is null or reply_to ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  postal_address text check (postal_address is null or char_length(postal_address) between 5 and 300),     -- printed in every promotional email
  api_key_enc text, webhook_secret_enc text,
  status text not null default 'needs_setup' check (status in ('needs_setup', 'connected', 'needs_attention')),
  status_detail text, domain_status text, last_checked_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create trigger trg_email_connections_updated before update on email_connections for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on email_connections for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on email_connections for each row execute function forbid_project_change();

create table email_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  kind text not null check (kind in ('transactional', 'promotional')),
  event text check (event is null or event in ('order_received', 'order_processing', 'order_completed', 'order_cancelled', 'refund_issued', 'shipping_update')),
  subject text not null check (char_length(btrim(subject)) between 1 and 200),
  body text not null check (char_length(body) between 1 and 20000),
  button_text text check (button_text is null or char_length(button_text) <= 40),
  button_url text check (button_url is null or (char_length(button_url) <= 500 and button_url ~ '^(https?://|\{\{)')),
  enabled boolean not null default false,                                                                    -- transactional templates send only when switched on
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check ((kind = 'transactional') = (event is not null))
);
create unique index email_templates_event_uq on email_templates (project_id, event) where event is not null;
create index email_templates_project_idx on email_templates (project_id, kind);
create trigger trg_email_templates_updated before update on email_templates for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on email_templates for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on email_templates for each row execute function forbid_project_change();

create table email_campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  template_id uuid references email_templates(id) on delete set null,
  subject text not null default '' check (char_length(subject) <= 200),
  body text not null default '' check (char_length(body) <= 20000),
  button_text text check (button_text is null or char_length(button_text) <= 40),
  button_url text check (button_url is null or (char_length(button_url) <= 500 and button_url ~ '^(https?://|\{\{)')),
  featured_product text check (featured_product is null or char_length(featured_product) <= 200),            -- fills {{product_name}}
  audience text not null default 'all' check (char_length(audience) <= 60),                                    -- a segment key: all, vip, ..., custom:<id>
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed')),
  scheduled_at timestamptz, queued_at timestamptz, finished_at timestamptz, total_recipients int not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index email_campaigns_project_idx on email_campaigns (project_id, created_at desc);
create trigger trg_email_campaigns_updated before update on email_campaigns for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on email_campaigns for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on email_campaigns for each row execute function forbid_project_change();
create trigger chk_project_template before insert or update on email_campaigns for each row execute function enforce_same_project('template_id:email_templates');

-- The owner edits drafts and schedules them; sending, finishing and cancelling are done by the server only.
create or replace function protect_campaign() returns trigger language plpgsql as $$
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
create trigger aa_protect_campaign before insert or update on email_campaigns for each row execute function protect_campaign();

create table message_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  channel text not null default 'email' check (channel in ('email')),
  kind text not null check (kind in ('transactional', 'promotional')),
  customer_id uuid references customers(id) on delete set null,
  campaign_id uuid references email_campaigns(id) on delete set null,
  template_event text, to_address text not null, subject text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped')),
  skip_reason text, provider_id text, attempts int not null default 0, error text,
  idempotency_key text not null check (char_length(idempotency_key) between 3 and 200), vars jsonb not null default '{}'::jsonb,
  sent_at timestamptz, delivered_at timestamptz, first_opened_at timestamptz, first_clicked_at timestamptz, open_count int not null default 0, click_count int not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (project_id, idempotency_key)
);
create index message_logs_campaign_idx on message_logs (campaign_id, status);
create index message_logs_queue_idx on message_logs (project_id, status, created_at) where status in ('queued', 'sending');
create index message_logs_provider_idx on message_logs (provider_id) where provider_id is not null;
create index message_logs_customer_idx on message_logs (customer_id, created_at desc) where customer_id is not null;
create trigger trg_message_logs_updated before update on message_logs for each row execute function set_updated_at();

-- Addresses we must never write to again (permanent bounce, spam complaint): applies to ALL email, promotional and transactional.
create table email_suppressions (
  project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email_normalized text not null,
  reason text not null check (reason in ('hard_bounce', 'complaint', 'manual')),
  created_at timestamptz not null default now(),
  primary key (project_id, email_normalized)
);

alter table email_connections enable row level security;
alter table email_templates enable row level security;
alter table email_campaigns enable row level security;
alter table message_logs enable row level security;
alter table email_suppressions enable row level security;
create policy email_connections_read on email_connections for select using (user_id = auth.uid());
create policy email_templates_owner on email_templates for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy email_campaigns_owner on email_campaigns for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy message_logs_read on message_logs for select using (user_id = auth.uid());
create policy email_suppressions_read on email_suppressions for select using (user_id = auth.uid());
revoke all on email_connections, email_templates, email_campaigns, message_logs, email_suppressions from anon, authenticated;
grant select (id, project_id, provider, from_email, from_name, reply_to, postal_address, status, status_detail, domain_status, last_checked_at, created_at, updated_at) on email_connections to authenticated;   -- never the key or secret
grant select, insert, update, delete on email_templates, email_campaigns to authenticated;
grant select on message_logs, email_suppressions to authenticated;
grant all on email_connections, email_templates, email_campaigns, message_logs, email_suppressions to service_role;

-- ===== helpers (server only)
create or replace function email_suppressed(p_project uuid, p_email text) returns boolean language sql stable as $$
  select exists (select 1 from email_suppressions where project_id = p_project and email_normalized = lower(btrim(p_email)));
$$;

-- Queue a campaign for the given customers. Only people who are subscribed, have an email address and are not suppressed are queued; everyone else is recorded as skipped with the reason.
create or replace function email_queue_campaign(p_campaign uuid, p_customers uuid[]) returns jsonb language plpgsql as $$
declare c email_campaigns; cu record; cid uuid; reason text; queued int := 0; skipped int := 0;
begin
  select * into c from email_campaigns where email_campaigns.id = p_campaign for update;
  if c.id is null then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  if c.status not in ('draft', 'scheduled') then raise exception 'This campaign has already been sent or is sending' using errcode = '23514'; end if;
  if btrim(c.subject) = '' or btrim(c.body) = '' then raise exception 'Add a subject and a message first' using errcode = '23514'; end if;
  foreach cid in array coalesce(p_customers, '{}') loop
    select * into cu from customers where customers.id = cid and project_id = c.project_id and deleted_at is null;
    reason := case when cu.id is null then 'unknown_customer' when coalesce(cu.email, '') = '' then 'no_email' when cu.email_marketing_consent <> 'subscribed' then 'no_consent'
                   when email_suppressed(c.project_id, cu.email) then 'suppressed' end;
    insert into message_logs (user_id, project_id, kind, customer_id, campaign_id, to_address, status, skip_reason, idempotency_key)
    values (c.user_id, c.project_id, 'promotional', cu.id, c.id, coalesce(cu.email, '-'), case when reason is null then 'queued' else 'skipped' end, reason, 'c:' || c.id || ':' || cid)
    on conflict (project_id, idempotency_key) do nothing;
    if reason is null then queued := queued + 1; else skipped := skipped + 1; end if;
  end loop;
  update email_campaigns set status = case when queued = 0 then 'sent' else 'sending' end, queued_at = now(), total_recipients = queued, finished_at = case when queued = 0 then now() end where email_campaigns.id = c.id;
  return jsonb_build_object('queued', queued, 'skipped', skipped);
end $$;

-- Queue one transactional email (order updates). The key makes it idempotent: the same order event never sends twice.
create or replace function email_queue_tx(p_project uuid, p_customer uuid, p_to text, p_event text, p_key text, p_vars jsonb) returns uuid language plpgsql as $$
declare v_user uuid; v_id uuid; v_sup boolean;
begin
  select user_id into v_user from projects where id = p_project;
  if v_user is null then raise exception 'Project not found' using errcode = 'P0002'; end if;
  v_sup := email_suppressed(p_project, p_to);
  insert into message_logs (user_id, project_id, kind, customer_id, template_event, to_address, status, skip_reason, idempotency_key, vars)
  values (v_user, p_project, 'transactional', p_customer, p_event, left(p_to, 320), case when v_sup then 'skipped' else 'queued' end, case when v_sup then 'suppressed' end, left(p_key, 200), coalesce(p_vars, '{}'::jsonb))
  on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  return v_id;
end $$;

-- Claim up to p_limit queued messages for sending. Promotional messages are re-checked against consent and suppression RIGHT NOW: a withdrawal or bounce since queuing stops them.
create or replace function email_claim_batch(p_project uuid, p_campaign uuid, p_kind text, p_limit int)
returns table (id uuid, kind text, customer_id uuid, to_address text, template_event text, vars jsonb, campaign_id uuid, customer_name text) language plpgsql as $$
declare r message_logs; cu customers; reason text;
begin
  update message_logs set status = 'queued' where project_id = p_project and status = 'sending' and updated_at < now() - interval '10 minutes' and attempts < 5;
  for r in select * from message_logs m where m.project_id = p_project and m.status = 'queued' and (p_campaign is null or m.campaign_id = p_campaign) and (p_kind is null or m.kind = p_kind)
           order by m.created_at limit greatest(1, least(coalesce(p_limit, 50), 100)) for update skip locked loop
    cu := null; reason := null;
    if r.customer_id is not null then select * into cu from customers where customers.id = r.customer_id; end if;
    if r.kind = 'promotional' and (cu.id is null or cu.deleted_at is not null or cu.email_marketing_consent <> 'subscribed') then reason := 'consent_withdrawn';
    elsif email_suppressed(p_project, r.to_address) then reason := 'suppressed'; end if;
    if reason is not null then update message_logs set status = 'skipped', skip_reason = reason where message_logs.id = r.id; continue; end if;
    update message_logs set status = 'sending', attempts = attempts + 1 where message_logs.id = r.id;
    id := r.id; kind := r.kind; customer_id := r.customer_id; to_address := r.to_address; template_event := r.template_event; vars := r.vars; campaign_id := r.campaign_id; customer_name := cu.name;
    return next;
  end loop;
end $$;

-- Record the outcome of a send attempt. A temporary failure goes back in the queue (up to 3 attempts).
create or replace function email_record_result(p_id uuid, p_ok boolean, p_provider_id text, p_subject text, p_error text, p_retry boolean) returns void language plpgsql as $$
begin
  if p_ok then update message_logs set status = 'sent', provider_id = p_provider_id, subject = left(p_subject, 300), sent_at = now(), error = null where id = p_id and status = 'sending';
  else update message_logs set status = case when p_retry and attempts < 3 then 'queued' else 'failed' end, error = left(p_error, 300), subject = coalesce(left(p_subject, 300), subject) where id = p_id and status = 'sending'; end if;
end $$;

-- Apply a delivery event reported by the provider. Idempotent; delivered never overwrites bounced or complained. A permanent bounce or a complaint suppresses the address;
-- a complaint also withdraws marketing consent.
create or replace function email_apply_event(p_project uuid, p_provider_id text, p_type text, p_at timestamptz, p_hard boolean) returns text language plpgsql as $$
declare m message_logs;
begin
  select * into m from message_logs where project_id = p_project and provider_id = p_provider_id;
  if m.id is null then return 'unknown_message'; end if;
  if p_type = 'delivered' then update message_logs set status = 'delivered', delivered_at = coalesce(delivered_at, p_at) where id = m.id and status in ('sending', 'sent');
  elsif p_type = 'opened' then update message_logs set open_count = open_count + 1, first_opened_at = coalesce(first_opened_at, p_at) where id = m.id;
  elsif p_type = 'clicked' then update message_logs set click_count = click_count + 1, first_clicked_at = coalesce(first_clicked_at, p_at) where id = m.id;
  elsif p_type = 'failed' then update message_logs set status = 'failed', error = 'Rejected by the email provider' where id = m.id and status in ('sending', 'sent');
  elsif p_type = 'bounced' then
    update message_logs set status = 'bounced', error = case when p_hard then 'Permanent bounce' else 'Temporary bounce' end where id = m.id and status in ('sending', 'sent', 'delivered');
    if p_hard then insert into email_suppressions (project_id, user_id, email_normalized, reason) values (m.project_id, m.user_id, lower(btrim(m.to_address)), 'hard_bounce') on conflict do nothing; end if;
  elsif p_type = 'complained' then
    update message_logs set status = 'complained' where id = m.id;
    insert into email_suppressions (project_id, user_id, email_normalized, reason) values (m.project_id, m.user_id, lower(btrim(m.to_address)), 'complaint') on conflict do nothing;
    if m.customer_id is not null then update customers set email_marketing_consent = 'unsubscribed', email_consent_source = 'spam complaint' where id = m.customer_id and email_marketing_consent <> 'unsubscribed'; end if;
  else return 'ignored'; end if;
  return 'ok';
end $$;

-- Unsubscribe (link in every promotional email). Marketing only: order updates are unaffected.
create or replace function email_unsubscribe(p_project uuid, p_customer uuid, p_source text) returns boolean language plpgsql as $$
begin
  update customers set email_marketing_consent = 'unsubscribed', email_consent_source = left(p_source, 120) where id = p_customer and project_id = p_project and email_marketing_consent <> 'unsubscribed';
  return found;
end $$;

create or replace function email_cancel_campaign(p_campaign uuid) returns int language plpgsql as $$
declare n int;
begin
  update message_logs set status = 'skipped', skip_reason = 'campaign_cancelled' where campaign_id = p_campaign and status in ('queued');
  get diagnostics n = row_count;
  update email_campaigns set status = 'cancelled', finished_at = now() where id = p_campaign and status in ('draft', 'scheduled', 'sending');
  return n;
end $$;

-- Marks campaigns whose messages are all handled as sent.
create or replace function email_finish_campaigns(p_project uuid) returns int language plpgsql as $$
declare n int;
begin
  update email_campaigns c set status = 'sent', finished_at = now() where c.project_id = p_project and c.status = 'sending'
     and not exists (select 1 from message_logs m where m.campaign_id = c.id and m.status in ('queued', 'sending'));
  get diagnostics n = row_count;
  return n;
end $$;

-- Campaign performance (runs as the caller, so row security applies).
create or replace function email_campaign_stats(p_campaign uuid) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'queued', count(*) filter (where status in ('queued', 'sending')), 'sent', count(*) filter (where status in ('sent', 'delivered', 'bounced', 'complained')),
    'delivered', count(*) filter (where status = 'delivered' or delivered_at is not null), 'bounced', count(*) filter (where status = 'bounced'), 'complained', count(*) filter (where status = 'complained'),
    'failed', count(*) filter (where status = 'failed'), 'skipped', count(*) filter (where status = 'skipped'),
    'opened', count(*) filter (where open_count > 0), 'clicked', count(*) filter (where click_count > 0))
  from message_logs where campaign_id = p_campaign;
$$;

revoke all on function email_suppressed(uuid, text), email_queue_campaign(uuid, uuid[]), email_queue_tx(uuid, uuid, text, text, text, jsonb), email_claim_batch(uuid, uuid, text, int),
  email_record_result(uuid, boolean, text, text, text, boolean), email_apply_event(uuid, text, text, timestamptz, boolean), email_unsubscribe(uuid, uuid, text), email_cancel_campaign(uuid), email_finish_campaigns(uuid) from public, anon, authenticated;
grant execute on function email_suppressed(uuid, text), email_queue_campaign(uuid, uuid[]), email_queue_tx(uuid, uuid, text, text, text, jsonb), email_claim_batch(uuid, uuid, text, int),
  email_record_result(uuid, boolean, text, text, text, boolean), email_apply_event(uuid, text, text, timestamptz, boolean), email_unsubscribe(uuid, uuid, text), email_cancel_campaign(uuid), email_finish_campaigns(uuid) to service_role;
revoke all on function email_campaign_stats(uuid) from public, anon;
grant execute on function email_campaign_stats(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
