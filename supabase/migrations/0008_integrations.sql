-- 0008: integrations (WooCommerce first). Run once, after 0001-0007. One transaction: all or nothing.
-- Design: the browser may READ integration status and sync history, but can never write them and can never read credentials.
-- Everything that changes integration state, and every import, runs on the server with the service role.
begin;

-- ===== 1. Integrations
create table integrations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  provider text not null check (provider in ('woocommerce')),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 120),
  external_account_id text not null check (char_length(external_account_id) between 1 and 300),   -- WooCommerce: the store's host name
  status text not null default 'connected' check (status in ('connected', 'needs_attention', 'disconnected')),
  config jsonb not null default '{}'::jsonb,           -- non-secret settings: status mapping, default costs, how far back to import
  sync_state jsonb not null default '{}'::jsonb,       -- resumable progress (cursor, page, phase)
  sync_lock_until timestamptz,
  last_sync_at timestamptz,
  last_sync_status text check (last_sync_status in ('success', 'partial', 'error')),
  last_error text,
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, provider, external_account_id)
);
create index integrations_project_idx on integrations (project_id);
create index integrations_user_idx on integrations (user_id);

create or replace function validate_integration() returns trigger language plpgsql as $$
declare lim int; n int;
begin
  new.display_name := btrim(new.display_name);
  if tg_op = 'UPDATE' and (new.provider is distinct from old.provider or new.external_account_id is distinct from old.external_account_id or new.user_id is distinct from old.user_id) then
    raise exception 'An integration cannot be pointed at a different account; add a new integration instead' using errcode = '23514';
  end if;
  -- plan limit: counts integrations that are not disconnected (also when a disconnected one is reconnected)
  if tg_op = 'INSERT' or (old.status = 'disconnected' and new.status <> 'disconnected') then
    select pl.max_integrations_per_project into lim from profiles p join plan_limits pl on pl.plan = p.plan where p.id = new.user_id;
    select count(*) into n from integrations where project_id = new.project_id and status <> 'disconnected' and id is distinct from new.id;
    if lim is not null and n >= lim then raise exception 'Integration limit reached for your plan (% per project)', lim using errcode = '53400'; end if;
  end if;
  if new.status = 'disconnected' and (tg_op = 'INSERT' or old.status <> 'disconnected') then new.disconnected_at := now(); end if;
  if new.status <> 'disconnected' then new.disconnected_at := null; end if;
  return new;
end $$;
create trigger trg_integrations_validate before insert or update on integrations for each row execute function validate_integration();
create trigger trg_integrations_updated before update on integrations for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on integrations for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on integrations for each row execute function forbid_project_change();

alter table integrations enable row level security;
create policy integrations_select on integrations for select using (user_id = auth.uid());
revoke insert, update, delete on integrations from anon, authenticated;       -- writes happen only on the server

-- ===== 2. Credentials: encrypted by the application, and unreadable/unwritable through the public API
create table integration_secrets (
  integration_id uuid primary key references integrations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  ciphertext text not null,                      -- AES-256-GCM, bound to this integration id; the key never reaches the database
  key_version smallint not null default 1,
  updated_at timestamptz not null default now()
);
alter table integration_secrets enable row level security;                    -- no policies: nobody but the service role
revoke all on integration_secrets from anon, authenticated;

-- ===== 3. Sync history (read-only for owners)
create table sync_runs (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid not null references integrations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  trigger text not null check (trigger in ('connect', 'manual', 'full', 'cron')),
  status text not null default 'running' check (status in ('running', 'success', 'partial', 'error')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms int,
  stats jsonb not null default '{}'::jsonb,
  error text
);
create index sync_runs_integration_idx on sync_runs (integration_id, started_at desc);
alter table sync_runs enable row level security;
create policy sync_runs_select on sync_runs for select using (user_id = auth.uid());
revoke insert, update, delete on sync_runs from anon, authenticated;

-- ===== 4. Rate limiting (server only)
create table rate_limits (key text not null, hit_at timestamptz not null default now());
create index rate_limits_key_idx on rate_limits (key, hit_at);
alter table rate_limits enable row level security;
revoke all on rate_limits from anon, authenticated;
create or replace function rate_limit_hit(p_key text, p_limit int, p_window_seconds int) returns boolean language plpgsql as $$
declare n int;
begin
  delete from rate_limits where hit_at < now() - interval '1 day';
  select count(*) into n from rate_limits where key = p_key and hit_at > now() - make_interval(secs => p_window_seconds);
  if n >= p_limit then return false; end if;
  insert into rate_limits (key) values (p_key);
  return true;
end $$;

create or replace function try_lock_integration(p_id uuid, p_seconds int) returns boolean language plpgsql as $$
declare ok boolean;
begin
  update integrations set sync_lock_until = now() + make_interval(secs => p_seconds)
   where id = p_id and status <> 'disconnected' and (sync_lock_until is null or sync_lock_until < now()) returning true into ok;
  return coalesce(ok, false);
end $$;

-- ===== 5. Imported data: where a record came from
alter table products add column source text not null default 'manual' check (source in ('manual', 'woocommerce')),
  add column integration_id uuid references integrations(id) on delete set null,      -- disconnecting never deletes imported history
  add column external_id text, add column last_synced_at timestamptz;
create unique index products_integration_external_uq on products (integration_id, external_id) where integration_id is not null and external_id is not null;
alter table orders add column source text not null default 'manual' check (source in ('manual', 'woocommerce')),
  add column integration_id uuid references integrations(id) on delete set null, add column external_id text, add column payment_method text;
create unique index orders_integration_external_uq on orders (integration_id, external_id) where integration_id is not null and external_id is not null;
alter table order_items add column external_id text, add column cost_pending boolean not null default false;   -- pending = product cost not known yet
alter table order_costs add column source text not null default 'manual' check (source in ('manual', 'default'));
create index order_items_pending_idx on order_items (project_id) where cost_pending;

-- ===== 6. Imported records belong to their integration: users cannot edit what the next sync would overwrite
create or replace function protect_imported_row() returns trigger language plpgsql as $$
declare allowed text[] := coalesce(tg_argv, '{}'::text[]);   -- tg_argv is NULL (not empty) for triggers without arguments
begin
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.source <> 'manual' or new.integration_id is not null or new.external_id is not null then
      raise exception 'Imported records can only be created by an integration' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.source <> 'manual' then raise exception 'Imported records are managed by their integration; disconnect the integration instead of deleting them' using errcode = '42501'; end if;
    return old;
  end if;
  if new.source is distinct from old.source or new.integration_id is distinct from old.integration_id or new.external_id is distinct from old.external_id then
    raise exception 'The origin of a record cannot be changed' using errcode = '42501';
  end if;
  if old.source <> 'manual' and (to_jsonb(new) - allowed - 'updated_at') is distinct from (to_jsonb(old) - allowed - 'updated_at') then
    raise exception 'Imported records are managed by their integration and cannot be edited here' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger chk_imported before insert or update or delete on products for each row execute function protect_imported_row();
create trigger chk_imported before insert or update or delete on orders for each row execute function protect_imported_row('campaign_id');

create or replace function protect_imported_items() returns trigger language plpgsql as $$
declare src text; oid uuid;
begin
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  oid := case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  select source into src from orders where id = oid;                       -- null when the whole order is being deleted
  if tg_op = 'INSERT' then
    if new.external_id is not null or (src is not null and src <> 'manual') then raise exception 'Items of imported orders are managed by their integration' using errcode = '42501'; end if;
    return new;
  elsif tg_op = 'DELETE' then
    if src is not null and src <> 'manual' then raise exception 'Items of imported orders are managed by their integration' using errcode = '42501'; end if;
    return old;
  end if;
  if new.order_id is distinct from old.order_id or new.external_id is distinct from old.external_id then raise exception 'Order items cannot be moved' using errcode = '42501'; end if;
  if src is not null and src <> 'manual' and (to_jsonb(new) - '{unit_cost_snapshot,cost_pending}'::text[]) is distinct from (to_jsonb(old) - '{unit_cost_snapshot,cost_pending}'::text[]) then
    raise exception 'Items of imported orders can only have their product cost changed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger chk_imported before insert or update or delete on order_items for each row execute function protect_imported_items();

-- A cost the user types always wins over an automatic default: editing marks it manual, and syncs never overwrite manual costs.
create or replace function order_costs_source() returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then new.source := 'manual';
    elsif new.amount is distinct from old.amount then new.source := 'manual'; end if;
  end if;
  return new;
end $$;
create trigger trg_order_costs_source before insert or update on order_costs for each row execute function order_costs_source();

-- ===== 7. A project with integrations keeps its currency (imported amounts are in that currency and are never converted)
create or replace function validate_project() returns trigger language plpgsql as $$
begin
  new.name := btrim(new.name);
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end if;
  if new.logo_path is not null and left(new.logo_path, length(new.user_id::text || '/' || new.id::text || '/')) <> new.user_id::text || '/' || new.id::text || '/' then
    raise exception 'logo_path must be inside this project''s folder' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.currency is distinct from old.currency and exists (select 1 from integrations where project_id = new.id) then
    raise exception 'The currency cannot be changed while the project has integrations: their data is in %', old.currency using errcode = '23514';
  end if;
  return new;
end $$;

-- ===== 8. Product cost helpers and cost flows
create or replace function product_unit_cost(p_product uuid, p_price numeric) returns numeric language sql stable as $$
  select coalesce(sum(case basis when 'fixed' then value else p_price * value / 100 end), 0)
  from product_costs where product_id = p_product and cost_key in ('sourcing', 'packaging', 'insert')
$$;
create or replace function product_has_cost(p_product uuid) returns boolean language sql stable as $$
  select exists (select 1 from product_costs where product_id = p_product and cost_key = 'sourcing')
$$;

-- Saving a product's costs also fills in imported order lines that were waiting for a cost (history is not rewritten otherwise).
create or replace function replace_product_costs(p_product_id uuid, p_keys text[], p_costs jsonb) returns void language plpgsql as $$
declare c jsonb;
begin
  if not exists (select 1 from products where id = p_product_id) then raise exception 'Product not found' using errcode = '42501'; end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;
  for c in select * from jsonb_array_elements(p_costs) loop
    if not ((c->>'key') = any (p_keys)) then raise exception 'Cost key % is outside the keys being replaced', c->>'key'; end if;
  end loop;
  delete from product_costs where product_id = p_product_id and cost_key = any (p_keys);
  insert into product_costs (user_id, product_id, cost_key, basis, value)
  select auth.uid(), p_product_id, e->>'key', e->>'basis', (e->>'value')::numeric from jsonb_array_elements(p_costs) e;
  if product_has_cost(p_product_id) then
    update order_items i set unit_cost_snapshot = product_unit_cost(p_product_id, i.unit_price), cost_pending = false
     where i.product_id = p_product_id and i.cost_pending;
  end if;
end $$;

-- Deliberate "rewrite history": re-cost every past order line of a product with its current costs.
create or replace function apply_costs_to_past_orders(p_product_id uuid) returns int language plpgsql as $$
declare n int;
begin
  if not exists (select 1 from products where id = p_product_id) then raise exception 'Product not found' using errcode = '42501'; end if;
  update order_items i set unit_cost_snapshot = product_unit_cost(p_product_id, i.unit_price), cost_pending = false where i.product_id = p_product_id;
  get diagnostics n = row_count;
  return n;
end $$;

-- Actual costs for one order (used for imported orders). Every cost sent becomes a manual cost, including 0 (an explicit "none").
create or replace function set_order_costs(p_order_id uuid, p_costs jsonb) returns void language plpgsql as $$
declare e jsonb;
begin
  if not exists (select 1 from orders where id = p_order_id) then raise exception 'Order not found' using errcode = '42501'; end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;
  for e in select * from jsonb_array_elements(p_costs) loop
    if (e->>'type') not in ('delivery', 'rto', 'return_shipping', 'cod_fee', 'gateway_fee', 'other') then raise exception 'Unknown cost type %', e->>'type'; end if;
    insert into order_costs (user_id, project_id, order_id, cost_type, amount, source)
    select o.user_id, o.project_id, o.id, e->>'type', (e->>'amount')::numeric, 'manual' from orders o where o.id = p_order_id
    on conflict (order_id, cost_type) do update set amount = excluded.amount, source = 'manual';
  end loop;
end $$;

create or replace function save_order(p_project_id uuid, p_id uuid, p_order jsonb, p_items jsonb, p_costs jsonb) returns uuid
language plpgsql as $$
declare v_id uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from projects where id = p_project_id) then raise exception 'Project not found' using errcode = '42501'; end if;
  if p_id is not null and exists (select 1 from orders where id = p_id and source <> 'manual') then
    raise exception 'Imported orders are managed by their integration and cannot be edited here' using errcode = '42501';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'An order needs at least one item'; end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;

  if p_id is null then
    insert into orders (user_id, project_id, order_ref, order_date, customer_ref, campaign_id, discount, shipping_charged, status, payment_status, refund_amount)
    values (v_uid, p_project_id, p_order->>'order_ref', (p_order->>'order_date')::date, nullif(p_order->>'customer_ref',''), nullif(p_order->>'campaign_id','')::uuid,
            coalesce((p_order->>'discount')::numeric,0), coalesce((p_order->>'shipping_charged')::numeric,0),
            coalesce(p_order->>'status','pending'), coalesce(p_order->>'payment_status','unpaid'), coalesce((p_order->>'refund_amount')::numeric,0))
    returning id into v_id;
  else
    update orders set order_ref = p_order->>'order_ref', order_date = (p_order->>'order_date')::date, customer_ref = nullif(p_order->>'customer_ref',''),
      campaign_id = nullif(p_order->>'campaign_id','')::uuid, discount = coalesce((p_order->>'discount')::numeric,0),
      shipping_charged = coalesce((p_order->>'shipping_charged')::numeric,0), status = coalesce(p_order->>'status','pending'),
      payment_status = coalesce(p_order->>'payment_status','unpaid'), refund_amount = coalesce((p_order->>'refund_amount')::numeric,0)
    where id = p_id and project_id = p_project_id and user_id = v_uid returning id into v_id;
    if v_id is null then raise exception 'Order not found' using errcode = '42501'; end if;
    delete from order_items where order_id = v_id;
    delete from order_costs where order_id = v_id;
  end if;

  insert into order_items (user_id, project_id, order_id, product_id, product_name, quantity, unit_price, unit_cost_snapshot)
  select v_uid, p_project_id, v_id, nullif(e->>'product_id','')::uuid, e->>'product_name', (e->>'quantity')::int, (e->>'unit_price')::numeric, coalesce((e->>'unit_cost')::numeric,0)
  from jsonb_array_elements(p_items) e;
  insert into order_costs (user_id, project_id, order_id, cost_type, amount)
  select v_uid, p_project_id, v_id, e->>'type', (e->>'amount')::numeric from jsonb_array_elements(p_costs) e where (e->>'amount')::numeric > 0;
  return v_id;
end $$;

-- ===== 9. Import functions (server only: service role). Each integration's data is written for ITS user and project.
create or replace function sync_upsert_products(p_integration_id uuid, p_items jsonb) returns jsonb language plpgsql as $$
declare v_user uuid; v_project uuid; e jsonb; v_pid uuid; ins int := 0; upd int := 0; v_sku text;
begin
  select user_id, project_id into v_user, v_project from integrations where id = p_integration_id and provider = 'woocommerce' and status <> 'disconnected';
  if v_user is null then raise exception 'Integration not found or disconnected' using errcode = 'P0002'; end if;
  for e in select * from jsonb_array_elements(p_items) loop
    v_sku := nullif(btrim(e->>'sku'), '');
    update products set name = e->>'name', selling_price = (e->>'price')::numeric, status = e->>'status', category = nullif(e->>'category', ''),
           image_url = nullif(e->>'image_url', ''), last_synced_at = now()
     where integration_id = p_integration_id and external_id = e->>'external_id' returning id into v_pid;
    if found then
      begin update products set sku = v_sku where id = v_pid and sku is distinct from v_sku;
      exception when unique_violation then null; end;                        -- keep the old SKU if the new one is taken
      upd := upd + 1;
    else
      begin
        insert into products (user_id, project_id, name, sku, selling_price, status, category, image_url, source, integration_id, external_id, last_synced_at)
        values (v_user, v_project, e->>'name', v_sku, (e->>'price')::numeric, e->>'status', nullif(e->>'category', ''), nullif(e->>'image_url', ''), 'woocommerce', p_integration_id, e->>'external_id', now());
      exception when unique_violation then                                   -- SKU already used in this project (another store or a manual product)
        insert into products (user_id, project_id, name, sku, selling_price, status, category, image_url, source, integration_id, external_id, last_synced_at)
        values (v_user, v_project, e->>'name', v_sku || '#' || (e->>'external_id'), (e->>'price')::numeric, e->>'status', nullif(e->>'category', ''), nullif(e->>'image_url', ''), 'woocommerce', p_integration_id, e->>'external_id', now());
      end;
      ins := ins + 1;
    end if;
  end loop;
  return jsonb_build_object('inserted', ins, 'updated', upd);
end $$;

-- After a complete pass over the catalogue: products no longer in the store are marked inactive (never deleted).
create or replace function sync_finish_products(p_integration_id uuid, p_started timestamptz) returns int language plpgsql as $$
declare n int;
begin
  update products set status = 'inactive' where integration_id = p_integration_id and status <> 'inactive' and (last_synced_at is null or last_synced_at < p_started);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function sync_upsert_orders(p_integration_id uuid, p_orders jsonb) returns jsonb language plpgsql as $$
declare v_user uuid; v_project uuid; e jsonb; it jsonb; c jsonb; v_oid uuid; is_new boolean; ref text; pid uuid; ucost numeric; pend boolean; prev jsonb;
        ins int := 0; upd int := 0; failures jsonb := '[]'::jsonb;
begin
  select user_id, project_id into v_user, v_project from integrations where id = p_integration_id and provider = 'woocommerce' and status <> 'disconnected';
  if v_user is null then raise exception 'Integration not found or disconnected' using errcode = 'P0002'; end if;
  for e in select * from jsonb_array_elements(p_orders) loop
    begin                                                                   -- one bad order must not lose the whole batch
      select id into v_oid from orders where integration_id = p_integration_id and external_id = e->>'external_id';
      is_new := v_oid is null;
      if is_new then
        ref := e->>'number';
        begin
          insert into orders (user_id, project_id, order_ref, order_date, customer_ref, discount, shipping_charged, status, payment_status, refund_amount, source, integration_id, external_id, payment_method)
          values (v_user, v_project, ref, (e->>'date')::date, nullif(e->>'customer_ref', ''), (e->>'discount')::numeric, (e->>'shipping_charged')::numeric, e->>'status', e->>'payment_status',
                  (e->>'refund_amount')::numeric, 'woocommerce', p_integration_id, e->>'external_id', nullif(e->>'payment_method', '')) returning id into v_oid;
        exception when unique_violation then                                -- order number already used in this project (another store or a manual order)
          insert into orders (user_id, project_id, order_ref, order_date, customer_ref, discount, shipping_charged, status, payment_status, refund_amount, source, integration_id, external_id, payment_method)
          values (v_user, v_project, ref || '-' || left(p_integration_id::text, 4), (e->>'date')::date, nullif(e->>'customer_ref', ''), (e->>'discount')::numeric, (e->>'shipping_charged')::numeric, e->>'status', e->>'payment_status',
                  (e->>'refund_amount')::numeric, 'woocommerce', p_integration_id, e->>'external_id', nullif(e->>'payment_method', '')) returning id into v_oid;
        end;
      else
        update orders set order_date = (e->>'date')::date, customer_ref = nullif(e->>'customer_ref', ''), discount = (e->>'discount')::numeric, shipping_charged = (e->>'shipping_charged')::numeric,
               status = e->>'status', payment_status = e->>'payment_status', refund_amount = (e->>'refund_amount')::numeric, payment_method = nullif(e->>'payment_method', '')
         where id = v_oid;
      end if;
      -- order lines: lines we already know keep their cost snapshot, so later cost edits never silently rewrite history
      select coalesce(jsonb_object_agg(external_id, jsonb_build_object('c', unit_cost_snapshot, 'p', cost_pending)), '{}'::jsonb) into prev from order_items where order_id = v_oid and external_id is not null;
      delete from order_items where order_id = v_oid;
      for it in select * from jsonb_array_elements(e->'items') loop
        select id into pid from products where integration_id = p_integration_id and external_id = it->>'product_external_id';
        if prev ? (it->>'external_id') then
          ucost := (prev->(it->>'external_id')->>'c')::numeric; pend := (prev->(it->>'external_id')->>'p')::boolean;
        elsif pid is not null and product_has_cost(pid) then
          ucost := product_unit_cost(pid, (it->>'unit_price')::numeric); pend := false;
        else
          ucost := 0; pend := true;                                         -- cost unknown until the user enters it
        end if;
        insert into order_items (user_id, project_id, order_id, product_id, product_name, quantity, unit_price, unit_cost_snapshot, cost_pending, external_id)
        values (v_user, v_project, v_oid, pid, it->>'name', (it->>'quantity')::int, (it->>'unit_price')::numeric, ucost, pend, it->>'external_id');
      end loop;
      -- automatic default costs follow the order's status; manual costs are never touched
      delete from order_costs where order_id = v_oid and source = 'default'
        and cost_type <> all (coalesce(array(select x->>'type' from jsonb_array_elements(e->'default_costs') x), '{}'::text[]));
      for c in select * from jsonb_array_elements(e->'default_costs') loop
        insert into order_costs (user_id, project_id, order_id, cost_type, amount, source) values (v_user, v_project, v_oid, c->>'type', (c->>'amount')::numeric, 'default')
        on conflict (order_id, cost_type) do update set amount = excluded.amount where order_costs.source = 'default';
      end loop;
      if is_new then ins := ins + 1; else upd := upd + 1; end if;
    exception when others then
      failures := failures || jsonb_build_object('external_id', e->>'external_id', 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('inserted', ins, 'updated', upd, 'failed', failures);
end $$;

-- ===== 10. Who may call what
revoke all on function rate_limit_hit(text, int, int) from public, anon, authenticated;
revoke all on function try_lock_integration(uuid, int) from public, anon, authenticated;
revoke all on function sync_upsert_products(uuid, jsonb) from public, anon, authenticated;
revoke all on function sync_finish_products(uuid, timestamptz) from public, anon, authenticated;
revoke all on function sync_upsert_orders(uuid, jsonb) from public, anon, authenticated;
grant execute on function rate_limit_hit(text, int, int), try_lock_integration(uuid, int), sync_upsert_products(uuid, jsonb), sync_finish_products(uuid, timestamptz), sync_upsert_orders(uuid, jsonb) to service_role;
revoke all on function apply_costs_to_past_orders(uuid), set_order_costs(uuid, jsonb) from public, anon;
grant execute on function apply_costs_to_past_orders(uuid), set_order_costs(uuid, jsonb) to authenticated;

-- Make the API (PostgREST) notice the new tables and functions straight away.
notify pgrst, 'reload schema';

commit;
