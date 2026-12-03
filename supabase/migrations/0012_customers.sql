-- 0012: CRM foundation (customers). Run once, after 0001-0011. One transaction: all or nothing. Purely additive: no existing table, row or column is changed
-- except one new nullable column, orders.customer_id.
-- Trust model: customers created from a connected store are written only by the server; the owner can read them and edit what is theirs to decide
-- (tags, notes, consent, soft-delete). Consent starts as 'unknown' = never send promotions.
begin;

create table customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  integration_id uuid references integrations(id) on delete set null,              -- the store this customer belongs to (customers are isolated per store)
  source text not null default 'woocommerce' check (source in ('woocommerce', 'manual', 'import')),
  external_id text,                                                                 -- WooCommerce customer id (registered accounts)
  name text check (name is null or char_length(name) <= 200),
  email text check (email is null or char_length(email) <= 320),
  email_normalized text check (email_normalized is null or char_length(email_normalized) <= 320),
  phone text check (phone is null or char_length(phone) <= 40),
  phone_normalized text check (phone_normalized is null or phone_normalized ~ '^\+[1-9][0-9]{7,14}$'),
  whatsapp_phone text check (whatsapp_phone is null or whatsapp_phone ~ '^\+[1-9][0-9]{7,14}$'),
  billing jsonb not null default '{}'::jsonb,
  shipping jsonb not null default '{}'::jsonb,
  city text check (city is null or char_length(city) <= 120),
  country text check (country is null or char_length(country) <= 2),
  acquisition_source text check (acquisition_source is null or char_length(acquisition_source) <= 120),   -- filled by tracking (Phase 3)
  utm jsonb not null default '{}'::jsonb,
  tags text[] not null default '{}' check (cardinality(tags) <= 30),
  notes text check (notes is null or char_length(notes) <= 4000),
  email_marketing_consent text not null default 'unknown' check (email_marketing_consent in ('unknown', 'subscribed', 'unsubscribed')),
  email_consent_at timestamptz, email_consent_source text,
  whatsapp_marketing_consent text not null default 'unknown' check (whatsapp_marketing_consent in ('unknown', 'subscribed', 'unsubscribed')),
  whatsapp_consent_at timestamptz, whatsapp_consent_source text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index customers_project_idx on customers (project_id) where deleted_at is null;
create index customers_email_idx on customers (project_id, email_normalized) where email_normalized is not null;
create unique index customers_external_uq on customers (integration_id, external_id) where integration_id is not null and external_id is not null;

-- One identity belongs to exactly one customer in one store: this is what makes accidental merging impossible.
create table customer_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  integration_id uuid references integrations(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  kind text not null check (kind in ('email', 'phone', 'woo_customer')),
  value text not null check (char_length(value) between 1 and 320),
  created_at timestamptz not null default now()
);
create unique index customer_identities_uq on customer_identities (project_id, coalesce(integration_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, value);
create index customer_identities_customer_idx on customer_identities (customer_id);

-- Append-only record of every consent change (who/what changed it, when).
create table consent_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  channel text not null check (channel in ('email', 'whatsapp')),
  status text not null check (status in ('unknown', 'subscribed', 'unsubscribed')),
  source text,
  created_at timestamptz not null default now()
);
create index consent_events_customer_idx on consent_events (customer_id, created_at desc);

alter table orders add column customer_id uuid references customers(id) on delete set null;
create index orders_customer_idx on orders (customer_id) where customer_id is not null;

-- ===== integrity: same ownership rules as every other project table
create trigger trg_customers_updated before update on customers for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on customers for each row execute function enforce_project_owner();
create trigger chk_project_owner before insert or update on customer_identities for each row execute function enforce_project_owner();
create trigger chk_project_owner before insert or update on consent_events for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on customers for each row execute function forbid_project_change();
create trigger chk_project_immutable before update on customer_identities for each row execute function forbid_project_change();
create trigger chk_project_customer before insert or update on orders for each row execute function enforce_same_project('customer_id:customers');
create trigger chk_project_c before insert or update on customer_identities for each row execute function enforce_same_project('customer_id:customers');
create trigger chk_project_c before insert or update on consent_events for each row execute function enforce_same_project('customer_id:customers');

-- Customers that came from a store are server-owned: the owner may only change tags, notes, WhatsApp number, consent and the deleted flag.
create or replace function protect_customer() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    if new.source = 'woocommerce' then raise exception 'Customers from a connected store are created by the store sync' using errcode = '42501'; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.source = 'woocommerce' then raise exception 'Customers from a connected store cannot be deleted; archive them instead' using errcode = '42501'; end if;
    return old;
  end if;
  if old.source = 'woocommerce' and (
       (to_jsonb(new) - 'tags' - 'notes' - 'whatsapp_phone' - 'deleted_at' - 'updated_at' - 'email_marketing_consent' - 'email_consent_at' - 'email_consent_source'
                      - 'whatsapp_marketing_consent' - 'whatsapp_consent_at' - 'whatsapp_consent_source')
    is distinct from
       (to_jsonb(old) - 'tags' - 'notes' - 'whatsapp_phone' - 'deleted_at' - 'updated_at' - 'email_marketing_consent' - 'email_consent_at' - 'email_consent_source'
                      - 'whatsapp_marketing_consent' - 'whatsapp_consent_at' - 'whatsapp_consent_source')) then
    raise exception 'This customer came from your store; only tags, notes, WhatsApp number, consent and archiving can be changed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger chk_customer before insert or update or delete on customers for each row execute function protect_customer();

-- Consent changes are always logged, and they stamp their own time (a client cannot back-date a consent).
create or replace function log_consent() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.email_marketing_consent <> 'unknown' then new.email_consent_at := now(); end if;
    if new.whatsapp_marketing_consent <> 'unknown' then new.whatsapp_consent_at := now(); end if;
    return new;
  end if;
  if new.email_marketing_consent is distinct from old.email_marketing_consent then new.email_consent_at := now(); end if;
  if new.whatsapp_marketing_consent is distinct from old.whatsapp_marketing_consent then new.whatsapp_consent_at := now(); end if;
  return new;
end $$;
create trigger aa_consent_stamp before insert or update on customers for each row execute function log_consent();
create or replace function log_consent_events() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.email_marketing_consent <> 'unknown' then insert into consent_events (user_id, project_id, customer_id, channel, status, source) values (new.user_id, new.project_id, new.id, 'email', new.email_marketing_consent, new.email_consent_source); end if;
    if new.whatsapp_marketing_consent <> 'unknown' then insert into consent_events (user_id, project_id, customer_id, channel, status, source) values (new.user_id, new.project_id, new.id, 'whatsapp', new.whatsapp_marketing_consent, new.whatsapp_consent_source); end if;
    return new;
  end if;
  if new.email_marketing_consent is distinct from old.email_marketing_consent then
    insert into consent_events (user_id, project_id, customer_id, channel, status, source) values (new.user_id, new.project_id, new.id, 'email', new.email_marketing_consent, new.email_consent_source); end if;
  if new.whatsapp_marketing_consent is distinct from old.whatsapp_marketing_consent then
    insert into consent_events (user_id, project_id, customer_id, channel, status, source) values (new.user_id, new.project_id, new.id, 'whatsapp', new.whatsapp_marketing_consent, new.whatsapp_consent_source); end if;
  return new;
end $$;
create trigger zz_consent_log after insert or update on customers for each row execute function log_consent_events();

-- The sync links orders to customers, so users may not re-point an imported order at another customer.
create or replace function protect_order_customer() returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and new.customer_id is distinct from old.customer_id and old.source <> 'manual' then
    raise exception 'The customer of an imported order is set by the store sync' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger chk_order_customer before update on orders for each row execute function protect_order_customer();

-- ===== RLS
alter table customers enable row level security;
alter table customer_identities enable row level security;
alter table consent_events enable row level security;
create policy customers_owner on customers for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy customer_identities_select on customer_identities for select using (user_id = auth.uid());
create policy consent_events_select on consent_events for select using (user_id = auth.uid());
revoke all on customer_identities, consent_events from anon, authenticated;
grant select on customer_identities, consent_events to authenticated;
revoke all on customers from anon;
grant select, insert, update, delete on customers to authenticated;
grant all on customers, customer_identities, consent_events to service_role;

-- ===== Identity resolution (server only). p_rows: [{order_external_id, woo_customer_id, name, email, email_normalized, phone, phone_normalized, billing, shipping, city, country}]
-- Order of trust: registered account id > email > phone. A phone match is NOT used when it would join someone with a different email (a shared family or
-- shop phone). Identities are unique per store, so a conflict means "keep them separate", never "merge". Re-running the same rows changes nothing.
create or replace function crm_link_orders(p_integration_id uuid, p_rows jsonb) returns jsonb language plpgsql as $$
declare v_user uuid; v_project uuid; e jsonb; v_oid uuid; v_c uuid; v_cand uuid; v_new boolean;
        w text; em text; ph text; created int := 0; linked int := 0; ambiguous int := 0; skipped int := 0; failures jsonb := '[]'::jsonb;
begin
  select user_id, project_id into v_user, v_project from integrations where id = p_integration_id and provider = 'woocommerce' and status <> 'disconnected';
  if v_user is null then raise exception 'Integration not found or disconnected' using errcode = 'P0002'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    begin
      select id into v_oid from orders where integration_id = p_integration_id and external_id = e->>'order_external_id';
      if v_oid is null then skipped := skipped + 1; continue; end if;
      w := nullif(e->>'woo_customer_id', ''); em := nullif(e->>'email_normalized', ''); ph := nullif(e->>'phone_normalized', '');
      v_c := null; v_new := false;
      if w is null and em is null and ph is null then skipped := skipped + 1; continue; end if;      -- nothing to identify the person by: leave unlinked
      if w is not null then select customer_id into v_c from customer_identities where project_id = v_project and integration_id = p_integration_id and kind = 'woo_customer' and value = w; end if;
      if v_c is null and em is not null then select customer_id into v_c from customer_identities where project_id = v_project and integration_id = p_integration_id and kind = 'email' and value = em; end if;
      if v_c is null and ph is not null then
        select customer_id into v_cand from customer_identities where project_id = v_project and integration_id = p_integration_id and kind = 'phone' and value = ph;
        if v_cand is not null then
          if em is not null and exists (select 1 from customer_identities where customer_id = v_cand and kind = 'email' and value <> em) then ambiguous := ambiguous + 1;   -- same phone, different email: different person
          else v_c := v_cand; end if;
        end if;
      end if;
      if v_c is null then
        insert into customers (user_id, project_id, integration_id, source, external_id, name, email, email_normalized, phone, phone_normalized, billing, shipping, city, country)
        values (v_user, v_project, p_integration_id, 'woocommerce', w, left(nullif(e->>'name', ''), 200), left(nullif(e->>'email', ''), 320), em, left(nullif(e->>'phone', ''), 40), ph,
                coalesce(e->'billing', '{}'::jsonb), coalesce(e->'shipping', '{}'::jsonb), left(nullif(e->>'city', ''), 120), left(nullif(upper(e->>'country'), ''), 2))
        on conflict (integration_id, external_id) where integration_id is not null and external_id is not null do update set updated_at = now()
        returning id into v_c;
        v_new := true;
      else
        update customers set name = coalesce(name, left(nullif(e->>'name', ''), 200)), email = coalesce(email, left(nullif(e->>'email', ''), 320)), email_normalized = coalesce(email_normalized, em),
               phone = coalesce(phone, left(nullif(e->>'phone', ''), 40)), phone_normalized = coalesce(phone_normalized, ph), external_id = coalesce(external_id, w),
               billing = case when coalesce(e->'billing', '{}'::jsonb) <> '{}'::jsonb then e->'billing' else billing end,
               shipping = case when coalesce(e->'shipping', '{}'::jsonb) <> '{}'::jsonb then e->'shipping' else shipping end,
               city = coalesce(left(nullif(e->>'city', ''), 120), city), country = coalesce(left(nullif(upper(e->>'country'), ''), 2), country)
         where id = v_c;
      end if;
      -- remember every identity we saw; one that already belongs to another customer stays there (never merged)
      if w is not null then insert into customer_identities (user_id, project_id, integration_id, customer_id, kind, value) values (v_user, v_project, p_integration_id, v_c, 'woo_customer', w) on conflict do nothing; end if;
      if em is not null then insert into customer_identities (user_id, project_id, integration_id, customer_id, kind, value) values (v_user, v_project, p_integration_id, v_c, 'email', em) on conflict do nothing; end if;
      if ph is not null then insert into customer_identities (user_id, project_id, integration_id, customer_id, kind, value) values (v_user, v_project, p_integration_id, v_c, 'phone', ph) on conflict do nothing; end if;
      update orders set customer_id = v_c where id = v_oid and customer_id is distinct from v_c;
      if v_new then created := created + 1; end if;
      linked := linked + 1;
    exception when others then
      if jsonb_array_length(failures) < 10 then failures := failures || jsonb_build_object('external_id', e->>'order_external_id', 'error', sqlerrm); end if;
    end;
  end loop;
  return jsonb_build_object('linked', linked, 'created', created, 'ambiguous', ambiguous, 'skipped', skipped, 'failed', failures);
end $$;
revoke all on function crm_link_orders(uuid, jsonb) from public, anon, authenticated;
grant execute on function crm_link_orders(uuid, jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
