-- 0017: automations (CRM Phase 6): event-driven multi-step workflows (email, WhatsApp, waits, conditions), execution history, retries, duplicate prevention, frequency caps.
-- Run once, after 0001-0016. Additive: new tables, two nullable columns on the message logs, and email_claim_batch gains one output column (same behaviour otherwise).
-- Trust model: workflows are written by the server only (it validates every step). Each workflow run has a unique key per trigger event, and every message a run sends has a unique key
-- per run and step, so replays, retries and webhook repeats can never send twice. Consent, suppression and the WhatsApp rules are enforced by the same database functions as campaigns.
begin;

create table automation_workflows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  template_key text,
  trigger text not null check (trigger in ('customer_created', 'order_placed', 'order_status', 'cart_abandoned', 'segment_entered')),
  trigger_value text check (trigger_value is null or char_length(trigger_value) <= 60),   -- order_status: the status group; segment_entered: the segment key
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 10),
  cap_days int not null default 0 check (cap_days between 0 and 365),                       -- frequency cap: at most one run per customer in this many days (0 = no cap)
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  enabled_at timestamptz, baseline_done boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index automation_workflows_project_idx on automation_workflows (project_id, status);
create trigger trg_automation_workflows_updated before update on automation_workflows for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on automation_workflows for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on automation_workflows for each row execute function forbid_project_change();

create table automation_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  workflow_id uuid not null references automation_workflows(id) on delete cascade,
  customer_id uuid references customers(id) on delete set null,
  trigger_key text not null check (char_length(trigger_key) between 3 and 200),
  context jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'completed', 'stopped', 'failed', 'baseline')),
  step_index int not null default 0 check (step_index >= 0),
  next_run_at timestamptz not null default now(), locked_until timestamptz,
  attempts int not null default 0, last_error text, stop_reason text,
  started_at timestamptz not null default now(), finished_at timestamptz,
  unique (workflow_id, trigger_key)                                                         -- the same event can never start the same workflow twice
);
create index automation_runs_due_idx on automation_runs (next_run_at) where status = 'active';
create index automation_runs_workflow_idx on automation_runs (workflow_id, started_at desc);
create index automation_runs_customer_idx on automation_runs (workflow_id, customer_id, started_at desc) where customer_id is not null;

create table automation_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  run_id uuid not null references automation_runs(id) on delete cascade,
  step_index int not null, kind text not null,
  outcome text not null check (outcome in ('ok', 'skipped', 'failed', 'stopped', 'waiting')),
  detail text check (detail is null or char_length(detail) <= 400),
  created_at timestamptz not null default now()
);
create index automation_logs_run_idx on automation_logs (run_id, created_at);

alter table automation_workflows enable row level security;
alter table automation_runs enable row level security;
alter table automation_logs enable row level security;
create policy automation_workflows_read on automation_workflows for select using (user_id = auth.uid());
create policy automation_runs_read on automation_runs for select using (user_id = auth.uid());
create policy automation_logs_read on automation_logs for select using (user_id = auth.uid());
revoke all on automation_workflows, automation_runs, automation_logs from anon, authenticated;
grant select on automation_workflows, automation_runs, automation_logs to authenticated;    -- the browser only reads; the server writes
grant all on automation_workflows, automation_runs, automation_logs to service_role;

-- Messages sent by automations are linked to them (history, "associated campaign or automation").
alter table message_logs add column template_id uuid references email_templates(id) on delete set null;
alter table message_logs add column automation_id uuid references automation_workflows(id) on delete set null;
alter table whatsapp_messages add column automation_id uuid references automation_workflows(id) on delete set null;
create index message_logs_automation_idx on message_logs (automation_id) where automation_id is not null;
create index whatsapp_messages_automation_idx on whatsapp_messages (automation_id) where automation_id is not null;

-- email_claim_batch now also returns the template id (for automation emails). Everything else is unchanged.
drop function email_claim_batch(uuid, uuid, text, int);
create function email_claim_batch(p_project uuid, p_campaign uuid, p_kind text, p_limit int)
returns table (id uuid, kind text, customer_id uuid, to_address text, template_event text, vars jsonb, campaign_id uuid, customer_name text, template_id uuid) language plpgsql as $$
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
    id := r.id; kind := r.kind; customer_id := r.customer_id; to_address := r.to_address; template_event := r.template_event; vars := r.vars; campaign_id := r.campaign_id; customer_name := cu.name; template_id := r.template_id;
    return next;
  end loop;
end $$;
revoke all on function email_claim_batch(uuid, uuid, text, int) from public, anon, authenticated;
grant execute on function email_claim_batch(uuid, uuid, text, int) to service_role;

-- ===== runs
-- Start a run for one trigger event. Returns the run id, or null when this event already started this workflow (duplicate). A customer inside the frequency cap is recorded as stopped.
create or replace function automation_enqueue_run(p_workflow uuid, p_customer uuid, p_key text, p_context jsonb, p_status text default 'active') returns uuid language plpgsql as $$
declare w automation_workflows; v_id uuid; v_capped boolean := false; v_status text := p_status; v_reason text;
begin
  select * into w from automation_workflows where id = p_workflow;
  if w.id is null then raise exception 'Workflow not found' using errcode = 'P0002'; end if;
  if p_status not in ('active', 'baseline') then raise exception 'Invalid status' using errcode = '22023'; end if;
  if p_customer is not null and not exists (select 1 from customers where id = p_customer and project_id = w.project_id) then raise exception 'Customer not in this project' using errcode = '23514'; end if;
  if p_status = 'active' and w.cap_days > 0 and p_customer is not null then
    v_capped := exists (select 1 from automation_runs where workflow_id = w.id and customer_id = p_customer and status not in ('baseline') and started_at > now() - make_interval(days => w.cap_days));
    if v_capped then v_status := 'stopped'; v_reason := 'frequency_cap'; end if;
  end if;
  insert into automation_runs (user_id, project_id, workflow_id, customer_id, trigger_key, context, status, stop_reason, finished_at)
  values (w.user_id, w.project_id, w.id, p_customer, left(p_key, 200), coalesce(p_context, '{}'::jsonb), v_status, v_reason, case when v_status <> 'active' then now() end)
  on conflict (workflow_id, trigger_key) do nothing returning id into v_id;
  return v_id;
end $$;

-- Take due runs (one worker at a time per run: a lock for 5 minutes, so a crashed worker's runs come back by themselves). Runs of paused workflows wait.
create or replace function automation_claim_runs(p_limit int, p_project uuid default null) returns setof automation_runs language plpgsql as $$
declare r automation_runs;
begin
  for r in select ar.* from automation_runs ar join automation_workflows w on w.id = ar.workflow_id
           where ar.status = 'active' and ar.next_run_at <= now() and (ar.locked_until is null or ar.locked_until < now()) and w.status = 'active' and (p_project is null or ar.project_id = p_project)
           order by ar.next_run_at limit greatest(1, least(coalesce(p_limit, 20), 100)) for update of ar skip locked loop
    update automation_runs set locked_until = now() + interval '5 minutes' where id = r.id;
    r.locked_until := now() + interval '5 minutes';
    return next r;
  end loop;
end $$;

create or replace function automation_advance(p_run uuid, p_step int, p_next timestamptz, p_status text, p_reason text) returns void language plpgsql as $$
begin
  if p_status not in ('active', 'completed', 'stopped') then raise exception 'Invalid status' using errcode = '22023'; end if;
  update automation_runs set step_index = p_step, next_run_at = coalesce(p_next, now()), status = p_status, stop_reason = left(p_reason, 200), locked_until = null, attempts = 0, last_error = null,
    finished_at = case when p_status <> 'active' then now() end where id = p_run and status = 'active';
end $$;

-- A step failed to run (not a message that was refused: those are recorded as skipped). Retry with a growing pause, then give up after 3 tries.
create or replace function automation_fail(p_run uuid, p_error text) returns text language plpgsql as $$
declare a int; st text;
begin
  update automation_runs set attempts = attempts + 1, last_error = left(p_error, 300), locked_until = null,
    next_run_at = now() + make_interval(mins => 5 * (attempts + 1)), status = case when attempts + 1 >= 3 then 'failed' else 'active' end,
    finished_at = case when attempts + 1 >= 3 then now() end where id = p_run and status = 'active' returning attempts, status into a, st;
  return st;
end $$;

-- A failed run can be retried safely: each step's message has a fixed key, so steps that already sent are not sent again.
create or replace function automation_retry(p_run uuid) returns boolean language plpgsql as $$
begin
  update automation_runs set status = 'active', attempts = 0, last_error = null, next_run_at = now(), locked_until = null, finished_at = null where id = p_run and status = 'failed';
  return found;
end $$;
create or replace function automation_stop(p_run uuid, p_reason text) returns boolean language plpgsql as $$
begin
  update automation_runs set status = 'stopped', stop_reason = left(p_reason, 200), locked_until = null, finished_at = now() where id = p_run and status = 'active';
  return found;
end $$;

create or replace function automation_log(p_run uuid, p_step int, p_kind text, p_outcome text, p_detail text) returns void language plpgsql as $$
declare r automation_runs;
begin
  select * into r from automation_runs where id = p_run; if r.id is null then return; end if;
  insert into automation_logs (user_id, project_id, run_id, step_index, kind, outcome, detail) values (r.user_id, r.project_id, r.id, p_step, left(p_kind, 40), p_outcome, left(p_detail, 400));
end $$;

-- Facts a condition step looks at, read live when the step runs.
create or replace function automation_customer_state(p_customer uuid, p_since timestamptz) returns jsonb language sql stable as $$
  select jsonb_build_object('found', c.id is not null, 'email_subscribed', coalesce(c.email_marketing_consent = 'subscribed', false), 'whatsapp_subscribed', coalesce(c.whatsapp_marketing_consent = 'subscribed', false),
    'order_count', (select count(*) from orders o where o.customer_id = c.id and o.status <> 'cancelled'),
    'purchased_since', exists (select 1 from orders o where o.customer_id = c.id and o.status <> 'cancelled' and o.order_date >= (p_since at time zone 'UTC')::date))
  from (select 1) x left join customers c on c.id = p_customer;
$$;

-- ===== message queues for automations (same consent, suppression and idempotency rules as campaigns)
create or replace function email_queue_automation(p_project uuid, p_customer uuid, p_to text, p_template uuid, p_kind text, p_key text, p_vars jsonb, p_automation uuid) returns jsonb language plpgsql as $$
declare v_user uuid; v_id uuid; cu customers; reason text; v_to text;
begin
  select user_id into v_user from projects where id = p_project;
  if v_user is null then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p_kind not in ('promotional', 'transactional') then raise exception 'Invalid kind' using errcode = '22023'; end if;
  if not exists (select 1 from email_templates where id = p_template and project_id = p_project) then raise exception 'Template not found' using errcode = 'P0002'; end if;
  if p_customer is not null then select * into cu from customers where customers.id = p_customer and project_id = p_project and deleted_at is null; end if;
  v_to := lower(btrim(coalesce(case when p_kind = 'promotional' then cu.email else coalesce(nullif(p_to, ''), cu.email) end, '')));
  reason := case when v_to = '' or v_to !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then 'no_email'
                 when p_kind = 'promotional' and (cu.id is null or cu.email_marketing_consent <> 'subscribed') then 'no_consent'
                 when email_suppressed(p_project, v_to) then 'suppressed' end;
  insert into message_logs (user_id, project_id, kind, customer_id, template_id, automation_id, to_address, status, skip_reason, idempotency_key, vars)
  values (v_user, p_project, p_kind, cu.id, p_template, p_automation, left(coalesce(nullif(v_to, ''), '-'), 320), case when reason is null then 'queued' else 'skipped' end, reason, left(p_key, 200), coalesce(p_vars, '{}'::jsonb))
  on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  return jsonb_build_object('id', v_id, 'queued', v_id is not null and reason is null, 'skip_reason', reason, 'duplicate', v_id is null);
end $$;

create or replace function wa_queue_automation(p_project uuid, p_customer uuid, p_template uuid, p_kind text, p_key text, p_vars jsonb, p_automation uuid) returns jsonb language plpgsql as $$
declare v_user uuid; v_id uuid; cu customers; ph text; reason text; attested boolean;
begin
  select user_id into v_user from projects where id = p_project;
  if v_user is null then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p_kind not in ('promotional', 'transactional') then raise exception 'Invalid kind' using errcode = '22023'; end if;
  if not exists (select 1 from whatsapp_templates where id = p_template and project_id = p_project) then raise exception 'Template not found' using errcode = 'P0002'; end if;
  if p_customer is not null then select * into cu from customers where customers.id = p_customer and project_id = p_project and deleted_at is null; end if;
  ph := coalesce(cu.whatsapp_phone, cu.phone_normalized);
  select tx_optin_confirmed into attested from whatsapp_connections where project_id = p_project;
  reason := case when cu.id is null then 'unknown_customer' when ph is null then 'no_phone' when cu.whatsapp_marketing_consent = 'unsubscribed' then 'consent_withdrawn'
                 when not wa_allowed(p_kind, cu.whatsapp_marketing_consent, attested) then case when p_kind = 'promotional' then 'no_consent' else 'no_permission' end end;
  insert into whatsapp_messages (user_id, project_id, direction, kind, customer_id, template_id, automation_id, phone, status, skip_reason, idempotency_key, vars)
  values (v_user, p_project, 'out', p_kind, cu.id, p_template, p_automation, coalesce(ph, '+10000000000'), case when reason is null then 'queued' else 'skipped' end, reason, left(p_key, 200), coalesce(p_vars, '{}'::jsonb))
  on conflict (project_id, idempotency_key) do nothing returning id into v_id;
  return jsonb_build_object('id', v_id, 'queued', v_id is not null and reason is null, 'skip_reason', reason, 'duplicate', v_id is null);
end $$;

-- Per-workflow numbers for the monitoring page.
create or replace function automation_stats(p_workflow uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('active', count(*) filter (where status = 'active'), 'completed', count(*) filter (where status = 'completed'), 'stopped', count(*) filter (where status = 'stopped'),
    'failed', count(*) filter (where status = 'failed'), 'baseline', count(*) filter (where status = 'baseline'), 'last_run', max(started_at) filter (where status <> 'baseline'))
  from automation_runs where workflow_id = p_workflow;
$$;

revoke all on function automation_enqueue_run(uuid, uuid, text, jsonb, text), automation_claim_runs(int, uuid), automation_advance(uuid, int, timestamptz, text, text), automation_fail(uuid, text), automation_retry(uuid),
  automation_stop(uuid, text), automation_log(uuid, int, text, text, text), email_queue_automation(uuid, uuid, text, uuid, text, text, jsonb, uuid), wa_queue_automation(uuid, uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function automation_enqueue_run(uuid, uuid, text, jsonb, text), automation_claim_runs(int, uuid), automation_advance(uuid, int, timestamptz, text, text), automation_fail(uuid, text), automation_retry(uuid),
  automation_stop(uuid, text), automation_log(uuid, int, text, text, text), email_queue_automation(uuid, uuid, text, uuid, text, text, jsonb, uuid), wa_queue_automation(uuid, uuid, uuid, text, text, jsonb, uuid) to service_role;
revoke all on function automation_customer_state(uuid, timestamptz) from public, anon, authenticated;
grant execute on function automation_customer_state(uuid, timestamptz) to service_role;
revoke all on function automation_stats(uuid) from public, anon;
grant execute on function automation_stats(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
