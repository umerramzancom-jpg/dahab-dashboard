-- 0020: Spin and win reminders. Run once, after 0001-0019. Purely additive.
-- The store's spin wheel plugin tells Andaza when a visitor wins a prize (a signed webhook, checked by the server). If the winner has not ordered after the
-- delay you choose, one WhatsApp reminder with their prize goes out. Only the server writes these tables; the owner can read them.
begin;

create table spin_settings (
  project_id uuid primary key references projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  secret_enc text,                                                                                 -- AES-256-GCM, written by the server only, never readable by the browser
  secret_set boolean not null default false,
  delay_minutes int not null default 120 check (delay_minutes between 5 and 2880),
  max_age_hours int not null default 72 check (max_age_hours between 1 and 720),                   -- never remind about a win older than this (for example after downtime)
  template_id uuid references whatsapp_templates(id) on delete set null,                           -- reminder for discount prizes
  params text[] not null default '{}' check (cardinality(params) <= 10),
  gift_template_id uuid references whatsapp_templates(id) on delete set null,                      -- optional separate reminder for "buy X get Y free" prizes
  gift_params text[] not null default '{}' check (cardinality(gift_params) <= 10),
  consent_attested boolean not null default false,                                                 -- the owner confirms the popup tells visitors they will get WhatsApp messages about their offer
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create trigger trg_spin_settings_updated before update on spin_settings for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on spin_settings for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on spin_settings for each row execute function forbid_project_change();
create trigger chk_project_template before insert or update on spin_settings for each row execute function enforce_same_project('template_id:whatsapp_templates', 'gift_template_id:whatsapp_templates');
alter table spin_settings enable row level security;
create policy spin_settings_read on spin_settings for select using (user_id = auth.uid());

create table spin_wins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  external_id text not null check (char_length(external_id) between 1 and 64),                     -- the plugin's own spin number: a repeated delivery never creates a second win
  customer_id uuid references customers(id) on delete set null,
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  prize_name text not null check (char_length(prize_name) between 1 and 191),
  kind text not null default 'discount' check (kind in ('discount', 'shipping', 'gift')),
  prize_value numeric(12,2),
  coupon_code text check (coupon_code is null or char_length(coupon_code) <= 64),
  expires_at timestamptz,
  shop_url text check (shop_url is null or char_length(shop_url) <= 300),
  won_at timestamptz not null default now(),
  remind_at timestamptz not null,
  status text not null default 'waiting' check (status in ('waiting', 'sent', 'converted', 'recovered', 'expired', 'skipped', 'failed')),
  detail text check (detail is null or char_length(detail) <= 300),
  reminded_at timestamptz,
  converted_at timestamptz,
  order_id uuid references orders(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (project_id, external_id)
);
create index spin_wins_due_idx on spin_wins (remind_at) where status = 'waiting';
create index spin_wins_project_idx on spin_wins (project_id, won_at desc);
create index spin_wins_customer_idx on spin_wins (customer_id) where status in ('waiting', 'sent');
create trigger trg_spin_wins_updated before update on spin_wins for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on spin_wins for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on spin_wins for each row execute function forbid_project_change();
alter table spin_wins enable row level security;
create policy spin_wins_read on spin_wins for select using (user_id = auth.uid());

-- Records one win. The number is matched to (or becomes) a customer of the store, so a later order from the same number is linked to the same person.
create or replace function spin_record(p_project uuid, p_external text, p_phone text, p_prize_name text, p_kind text, p_prize_value numeric, p_coupon text, p_expires timestamptz, p_shop_url text, p_won_at timestamptz)
returns jsonb language plpgsql as $$
declare s spin_settings; v_int uuid; v_c uuid; cu customers; v_won timestamptz; v_id uuid; v_status text := 'waiting'; v_detail text; v_remind timestamptz;
begin
  select * into s from spin_settings where project_id = p_project;
  if s.project_id is null or not s.enabled then return jsonb_build_object('recorded', false, 'reason', 'off'); end if;
  if p_kind not in ('discount', 'shipping', 'gift') then p_kind := 'discount'; end if;
  select id into v_int from integrations where project_id = p_project and provider = 'woocommerce' and status <> 'disconnected' order by created_at limit 1;
  if v_int is null then return jsonb_build_object('recorded', false, 'reason', 'no_store'); end if;
  select customer_id into v_c from customer_identities where project_id = p_project and integration_id = v_int and kind = 'phone' and value = p_phone;
  if v_c is null then
    insert into customers (user_id, project_id, integration_id, source, phone, phone_normalized) values (s.user_id, p_project, v_int, 'woocommerce', p_phone, p_phone) returning id into v_c;
    insert into customer_identities (user_id, project_id, integration_id, customer_id, kind, value) values (s.user_id, p_project, v_int, v_c, 'phone', p_phone) on conflict do nothing;
  end if;
  select * into cu from customers where id = v_c;
  if s.consent_attested and cu.whatsapp_marketing_consent = 'unknown' then
    update customers set whatsapp_marketing_consent = 'subscribed', whatsapp_consent_source = 'spin_wheel' where id = v_c;       -- the log trigger records who/when
    cu.whatsapp_marketing_consent := 'subscribed';
  end if;
  v_won := least(coalesce(p_won_at, now()), now());
  v_remind := greatest(v_won, now() - interval '5 minutes') + make_interval(mins => s.delay_minutes);
  if cu.whatsapp_marketing_consent = 'unsubscribed' then v_status := 'skipped'; v_detail := 'This person opted out of WhatsApp messages.';
  elsif cu.whatsapp_marketing_consent <> 'subscribed' then v_status := 'skipped'; v_detail := 'No permission to message this number yet. Confirm the popup consent in the settings.';
  elsif p_expires is not null and p_expires <= v_remind then v_status := 'skipped'; v_detail := 'The prize expires before the reminder is due.';
  end if;
  insert into spin_wins (user_id, project_id, external_id, customer_id, phone, prize_name, kind, prize_value, coupon_code, expires_at, shop_url, won_at, remind_at, status, detail)
  values (s.user_id, p_project, left(p_external, 64), v_c, p_phone, left(p_prize_name, 191), p_kind, p_prize_value, left(nullif(p_coupon, ''), 64), p_expires, left(p_shop_url, 300), v_won, v_remind, v_status, v_detail)
  on conflict (project_id, external_id) do nothing returning id into v_id;
  if v_id is null then return jsonb_build_object('recorded', false, 'reason', 'duplicate'); end if;
  return jsonb_build_object('recorded', true, 'id', v_id, 'status', v_status);
end $$;

-- Decides what to do with one win that is due. Everything is checked again here, at the moment of sending.
create or replace function spin_prepare(p_id uuid) returns jsonb language plpgsql as $$
declare w spin_wins; s spin_settings; cu customers; v_order uuid; v_tpl uuid; v_params text[];
begin
  select * into w from spin_wins where id = p_id for update;
  if w.id is null then return jsonb_build_object('action', 'none'); end if;
  if w.status <> 'waiting' then return jsonb_build_object('action', 'none'); end if;
  select * into s from spin_settings where project_id = w.project_id;
  if s.project_id is null or not s.enabled then return jsonb_build_object('action', 'wait'); end if;
  if w.remind_at > now() then return jsonb_build_object('action', 'wait'); end if;
  select id into v_order from orders where customer_id = w.customer_id and customer_id is not null and status <> 'cancelled' and created_at >= w.created_at and order_date >= (w.won_at at time zone 'UTC')::date - 1 order by created_at limit 1;
  if v_order is not null then update spin_wins set status = 'converted', order_id = v_order, converted_at = now(), detail = 'Ordered before the reminder was due.' where id = w.id; return jsonb_build_object('action', 'converted'); end if;
  if now() - w.won_at > make_interval(hours => s.max_age_hours) then update spin_wins set status = 'expired', detail = 'Too late to remind.' where id = w.id; return jsonb_build_object('action', 'expired'); end if;
  if w.expires_at is not null and w.expires_at <= now() then update spin_wins set status = 'expired', detail = 'The prize had already expired.' where id = w.id; return jsonb_build_object('action', 'expired'); end if;
  v_tpl := case when w.kind = 'gift' and s.gift_template_id is not null then s.gift_template_id else s.template_id end;
  v_params := case when w.kind = 'gift' and s.gift_template_id is not null then s.gift_params else s.params end;
  if v_tpl is null then update spin_wins set status = 'failed', detail = 'No reminder template is chosen in the settings.' where id = w.id; return jsonb_build_object('action', 'failed'); end if;
  select * into cu from customers where id = w.customer_id;
  return jsonb_build_object('action', 'send', 'project_id', w.project_id, 'customer_id', w.customer_id, 'template_id', v_tpl, 'params', to_jsonb(v_params), 'customer_name', cu.name,
    'prize_name', w.prize_name, 'kind', w.kind, 'coupon_code', w.coupon_code, 'expires_at', w.expires_at, 'shop_url', w.shop_url);
end $$;

-- Moves a waiting win to its final state (sent, skipped or failed). Anything else is left alone.
create or replace function spin_mark(p_id uuid, p_status text, p_detail text) returns boolean language plpgsql as $$
declare n int;
begin
  if p_status not in ('sent', 'skipped', 'failed') then raise exception 'Invalid status' using errcode = '22023'; end if;
  update spin_wins set status = p_status, detail = left(p_detail, 300), reminded_at = case when p_status = 'sent' then now() else reminded_at end where id = p_id and status = 'waiting';
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- A new store order arrived: the person's open wins are no longer "waiting" (they ordered) or become "recovered" (they ordered after the reminder).
create or replace function spin_order_placed(p_project uuid, p_order_external_id text) returns int language plpgsql as $$
declare o orders; n int;
begin
  select ord.* into o from orders ord join integrations i on i.id = ord.integration_id where i.project_id = p_project and ord.external_id = p_order_external_id and ord.status <> 'cancelled';
  if o.id is null or o.customer_id is null then return 0; end if;
  update spin_wins set status = case when status = 'waiting' then 'converted' else 'recovered' end, order_id = o.id, converted_at = now(),
         detail = case when status = 'waiting' then 'Ordered before the reminder was due.' else 'Ordered after the reminder.' end
   where project_id = p_project and customer_id = o.customer_id and status in ('waiting', 'sent') and created_at <= o.created_at;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function spin_stats(p_project uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('total', count(*), 'waiting', count(*) filter (where status = 'waiting'), 'sent', count(*) filter (where status = 'sent'),
    'converted', count(*) filter (where status = 'converted'), 'recovered', count(*) filter (where status = 'recovered'), 'expired', count(*) filter (where status = 'expired'),
    'skipped', count(*) filter (where status = 'skipped'), 'failed', count(*) filter (where status = 'failed'))
  from spin_wins where project_id = p_project;
$$;

revoke all on spin_settings, spin_wins from anon, authenticated;
grant select (project_id, user_id, enabled, secret_set, delay_minutes, max_age_hours, template_id, params, gift_template_id, gift_params, consent_attested, created_at, updated_at) on spin_settings to authenticated;
grant select on spin_wins to authenticated;
grant all on spin_settings, spin_wins to service_role;
revoke all on function spin_record(uuid, text, text, text, text, numeric, text, timestamptz, text, timestamptz), spin_prepare(uuid), spin_mark(uuid, text, text), spin_order_placed(uuid, text) from public, anon, authenticated;
grant execute on function spin_record(uuid, text, text, text, text, numeric, text, timestamptz, text, timestamptz), spin_prepare(uuid), spin_mark(uuid, text, text), spin_order_placed(uuid, text) to service_role;
revoke all on function spin_stats(uuid) from public, anon;
grant execute on function spin_stats(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
