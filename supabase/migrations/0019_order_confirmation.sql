-- 0019: WhatsApp order confirmation (cash on delivery). Run once, after 0001-0018. Purely additive.
-- A new order gets one WhatsApp message with two quick-reply buttons. The customer's tap confirms or declines the order. Trust model: only the server writes these tables;
-- an answer from WhatsApp is accepted only for the phone number the question was sent to, and only while the question is still open.
begin;

alter table whatsapp_templates add column buttons jsonb not null default '[]'::jsonb;           -- [{ "type": "QUICK_REPLY", "text": "Confirm" }, ...] in Meta's order (the index is the position)

create table confirmation_settings (
  project_id uuid primary key references projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  template_id uuid references whatsapp_templates(id) on delete set null,
  params text[] not null default '{}' check (cardinality(params) <= 10),
  confirm_button int not null default 0 check (confirm_button between 0 and 2),
  decline_button int not null default 1 check (decline_button between 0 and 2),
  ask_statuses text[] not null default '{processing,on-hold,pending}' check (cardinality(ask_statuses) between 1 and 12),   -- ask only while the store order has one of these statuses
  confirmed_wc_status text not null default 'processing' check (confirmed_wc_status ~ '^[a-z0-9_-]{1,40}$'),
  declined_wc_status text not null default 'cancelled' check (declined_wc_status ~ '^[a-z0-9_-]{1,40}$'),
  writeback boolean not null default false,                                                        -- also change the order status in WooCommerce (needs a Read/Write API key)
  no_reply_hours int not null default 24 check (no_reply_hours between 1 and 168),
  thank_you boolean not null default true,                                                         -- send a short thank-you after a tap (allowed: the customer just wrote to us)
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (confirm_button <> decline_button)
);
create trigger trg_confirmation_settings_updated before update on confirmation_settings for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on confirmation_settings for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on confirmation_settings for each row execute function forbid_project_change();
create trigger chk_project_template before insert or update on confirmation_settings for each row execute function enforce_same_project('template_id:whatsapp_templates');
alter table confirmation_settings enable row level security;
create policy confirmation_settings_read on confirmation_settings for select using (user_id = auth.uid());

create table order_confirmations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  order_id uuid not null unique references orders(id) on delete cascade,
  customer_id uuid references customers(id) on delete set null,
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'declined', 'no_answer', 'unreachable', 'skipped')),
  detail text check (detail is null or char_length(detail) <= 300),
  message_key text not null check (char_length(message_key) between 3 and 200),
  attempts int not null default 1,
  asked_at timestamptz not null default now(),
  answered_at timestamptz,
  answer_source text check (answer_source in ('whatsapp', 'manual')),
  wc_status text,                                                                                  -- the WooCommerce status we set (or tried to set)
  wc_sync text not null default 'none' check (wc_sync in ('none', 'pending', 'done', 'failed')),
  wc_error text check (wc_error is null or char_length(wc_error) <= 300),
  wc_attempts int not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index order_confirmations_project_idx on order_confirmations (project_id, status, asked_at desc);
create index order_confirmations_wc_idx on order_confirmations (project_id) where wc_sync in ('pending', 'failed');
create trigger trg_order_confirmations_updated before update on order_confirmations for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on order_confirmations for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on order_confirmations for each row execute function forbid_project_change();
alter table order_confirmations enable row level security;
create policy order_confirmations_read on order_confirmations for select using (user_id = auth.uid());

-- Opens a question for an order. Returns null when this order already has one (a repeated store webhook never asks twice).
create or replace function confirmation_start(p_project uuid, p_order uuid, p_customer uuid) returns jsonb language plpgsql as $$
declare v_user uuid; v_id uuid; cu customers; ph text;
begin
  select user_id into v_user from orders where id = p_order and project_id = p_project;
  if v_user is null then raise exception 'Order not found' using errcode = 'P0002'; end if;
  select * into cu from customers where customers.id = p_customer and project_id = p_project and deleted_at is null;
  ph := coalesce(cu.whatsapp_phone, cu.phone_normalized);
  if ph is null then return jsonb_build_object('id', null, 'reason', 'no_phone'); end if;
  insert into order_confirmations (user_id, project_id, order_id, customer_id, phone, message_key) values (v_user, p_project, p_order, cu.id, ph, 'confirm:' || p_order)
  on conflict (order_id) do nothing returning id into v_id;
  return jsonb_build_object('id', v_id, 'reason', case when v_id is null then 'duplicate' end);
end $$;

-- Records the customer's (or the owner's) answer and moves the order in Andaza. Returns what changed so the server can update WooCommerce too.
-- 'yes': a pending order becomes confirmed. 'no': a pending or confirmed order becomes cancelled. An order that has already moved on (shipped, delivered, cancelled...) keeps its status.
create or replace function confirmation_answer(p_id uuid, p_answer text, p_source text, p_phone text, p_writeback boolean, p_wc_status text) returns jsonb language plpgsql as $$
declare c order_confirmations; o orders; v_new text; v_note text;
begin
  if p_answer not in ('yes', 'no') or p_source not in ('whatsapp', 'manual') then raise exception 'Invalid answer' using errcode = '22023'; end if;
  select * into c from order_confirmations where id = p_id for update;
  if not found then return jsonb_build_object('changed', false, 'reason', 'not_found'); end if;
  if c.status in ('confirmed', 'declined') then return jsonb_build_object('changed', false, 'reason', 'already_' || c.status); end if;
  if p_source = 'whatsapp' and (c.status not in ('pending', 'no_answer') or p_phone is distinct from c.phone) then
    return jsonb_build_object('changed', false, 'reason', case when p_phone is distinct from c.phone then 'phone_mismatch' else 'not_open' end);
  end if;
  select * into o from orders where id = c.order_id for update;
  v_new := o.status;
  if p_answer = 'yes' and o.status = 'pending' then v_new := 'confirmed';
  elsif p_answer = 'no' and o.status in ('pending', 'confirmed') then v_new := 'cancelled'; end if;
  if v_new <> o.status then update orders set status = v_new where id = o.id; end if;
  v_note := case when v_new = o.status and o.status not in ('pending', 'confirmed') and not (p_answer = 'yes' and o.status = 'confirmed') then 'The order was already ' || o.status || ' when the answer came in.' end;
  update order_confirmations set status = case when p_answer = 'yes' then 'confirmed' else 'declined' end, answered_at = now(), answer_source = p_source, detail = v_note,
    wc_status = case when p_writeback and v_note is null then p_wc_status end, wc_sync = case when p_writeback and v_note is null then 'pending' else 'none' end, wc_error = null, wc_attempts = 0 where id = c.id;
  return jsonb_build_object('changed', true, 'status', case when p_answer = 'yes' then 'confirmed' else 'declined' end, 'order_id', o.id, 'external_id', o.external_id, 'integration_id', o.integration_id,
    'order_status', v_new, 'writeback', p_writeback and v_note is null, 'note', v_note, 'customer_id', c.customer_id);
end $$;

create or replace function confirmation_wc_result(p_id uuid, p_ok boolean, p_error text) returns void language sql as $$
  update order_confirmations set wc_sync = case when p_ok then 'done' else 'failed' end, wc_error = case when p_ok then null else left(coalesce(p_error, 'Failed'), 300) end, wc_attempts = wc_attempts + 1
  where id = p_id and wc_sync in ('pending', 'failed');
$$;

-- Marks questions that will not be answered: the message could not be delivered (not on WhatsApp, blocked...), or nobody replied in time.
create or replace function confirmation_sweep(p_project uuid default null) returns jsonb language plpgsql as $$
declare n_un int := 0; n_sk int := 0; n_no int := 0;
begin
  with m as (
    select c.id, w.status as ms, w.skip_reason, w.error_code, w.error from order_confirmations c
    join whatsapp_messages w on w.project_id = c.project_id and w.idempotency_key = c.message_key
    where c.status = 'pending' and (p_project is null or c.project_id = p_project) and w.status in ('failed', 'skipped')),
  u as (update order_confirmations c set status = case when m.ms = 'skipped' then 'skipped' else 'unreachable' end,
      detail = left(case when m.ms = 'skipped' then 'Not sent: ' || coalesce(m.skip_reason, 'not allowed')
                         when m.error_code = '131026' then 'This number is not on WhatsApp'
                         else coalesce(m.error, 'WhatsApp could not deliver the message') end, 300)
    from m where c.id = m.id returning c.status)
  select count(*) filter (where status = 'unreachable'), count(*) filter (where status = 'skipped') into n_un, n_sk from u;
  with s as (select c.id from order_confirmations c join confirmation_settings s on s.project_id = c.project_id
    join whatsapp_messages w on w.project_id = c.project_id and w.idempotency_key = c.message_key
    where c.status = 'pending' and (p_project is null or c.project_id = p_project) and w.status in ('sent', 'delivered', 'read') and c.asked_at < now() - make_interval(hours => s.no_reply_hours)),
  u as (update order_confirmations c set status = 'no_answer', detail = 'No reply yet' from s where c.id = s.id returning 1)
  select count(*) into n_no from u;
  return jsonb_build_object('unreachable', n_un, 'skipped', n_sk, 'no_answer', n_no);
end $$;

-- Asks again (a customer who did not answer, or a message that failed): a new message key, back to pending.
create or replace function confirmation_reask(p_id uuid) returns jsonb language plpgsql as $$
declare c order_confirmations; v_key text;
begin
  select * into c from order_confirmations where id = p_id for update;
  if not found or c.status not in ('no_answer', 'unreachable', 'skipped') then return jsonb_build_object('ok', false); end if;
  v_key := 'confirm:' || c.order_id || ':' || (c.attempts + 1);
  update order_confirmations set status = 'pending', attempts = attempts + 1, message_key = v_key, asked_at = now(), detail = null where id = p_id;
  return jsonb_build_object('ok', true, 'key', v_key, 'order_id', c.order_id, 'customer_id', c.customer_id);
end $$;

revoke all on function confirmation_start(uuid, uuid, uuid), confirmation_answer(uuid, text, text, text, boolean, text), confirmation_wc_result(uuid, boolean, text), confirmation_sweep(uuid), confirmation_reask(uuid) from public, anon, authenticated;
grant execute on function confirmation_start(uuid, uuid, uuid), confirmation_answer(uuid, text, text, text, boolean, text), confirmation_wc_result(uuid, boolean, text), confirmation_sweep(uuid), confirmation_reask(uuid) to service_role;

notify pgrst, 'reload schema';
commit;

-- Newer Supabase projects no longer hand new tables to the API roles automatically, so say it out loud.
grant select on confirmation_settings, order_confirmations to authenticated;
grant all on confirmation_settings, order_confirmations to service_role;
