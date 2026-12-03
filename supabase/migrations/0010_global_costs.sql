-- Andaza 0010: Global store costs, per-product overrides, profitability targets.
-- Backward compatible: nothing changes for existing products or orders until a global cost is switched on. No rows are deleted or rewritten.

-- ===== 1. Store-level cost settings (one row per cost per project; never copied into product rows)
create table store_cost_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  cost_key text not null check (cost_key in ('packaging', 'cod_fee', 'refund_provision') or cost_key ~ '^extra_[a-z0-9_]{1,40}$'),   -- extra_* = future / custom store costs, no redesign needed
  label text check (label is null or char_length(label) <= 80),
  enabled boolean not null default false,
  fixed_amount numeric(14,2) not null default 0 check (fixed_amount >= 0),
  pct numeric(7,4) not null default 0 check (pct >= 0 and pct <= 100),
  pct_basis text not null default 'order_revenue' check (pct_basis in ('order_revenue', 'selling_price')),
  allocation text not null default 'per_order' check (allocation in ('per_order', 'per_item')),   -- how the FIXED part is charged
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, cost_key)
);
alter table store_cost_settings enable row level security;
create policy store_cost_settings_owner on store_cost_settings for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create trigger chk_project_owner before insert or update on store_cost_settings for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on store_cost_settings for each row execute function forbid_project_change();
create trigger trg_store_cost_settings_updated before update on store_cost_settings for each row execute function set_updated_at();

-- ===== 2. Product overrides: no row = use the global default; mode custom = this product's own value; mode exclude = this cost does not apply
alter table product_costs add column mode text not null default 'custom' check (mode in ('custom', 'exclude'));
alter table product_costs add constraint product_costs_exclude_zero check (mode = 'custom' or value = 0);
do $$ declare n text; begin
  for n in select conname from pg_constraint where conrelid = 'product_costs'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%cost_key%in%' loop
    execute format('alter table product_costs drop constraint %I', n);
  end loop;
end $$;
alter table product_costs add constraint product_costs_cost_key_check check (cost_key in (
  'sourcing','packaging','insert','delivery','cod_fee','gateway_fee','refund_provision','rto','return_shipping','rent','utilities','other') or cost_key ~ '^extra_[a-z0-9_]{1,40}$');

-- ===== 3. Order-level snapshots of global costs (source 'global'; manual still wins, historical rows are never rewritten silently)
do $$ declare n text; begin
  for n in select conname from pg_constraint where conrelid = 'order_costs'::regclass and contype = 'c' and (pg_get_constraintdef(oid) like '%cost_type%' or pg_get_constraintdef(oid) like '%source%') loop
    execute format('alter table order_costs drop constraint %I', n);
  end loop;
end $$;
alter table order_costs add constraint order_costs_cost_type_check check (cost_type in (
  'delivery','rto','return_shipping','cod_fee','gateway_fee','other','packaging','refund_provision') or cost_type ~ '^extra_[a-z0-9_]{1,40}$');
alter table order_costs add constraint order_costs_source_check check (source in ('manual', 'default', 'global'));

-- ===== 4. Profitability targets and testing-budget range (project level)
alter table projects add column target_profit_per_order numeric(14,2) not null default 0 check (target_profit_per_order >= 0);
alter table projects add column target_margin_pct numeric(5,2) check (target_margin_pct is null or (target_margin_pct >= 0 and target_margin_pct < 100));
alter table projects add column budget_multiplier_low numeric(4,1) not null default 2 check (budget_multiplier_low > 0);
alter table projects add column budget_multiplier_high numeric(4,1) not null default 3 check (budget_multiplier_high >= budget_multiplier_low);

-- ===== 5. Saving product costs now also stores overrides (mode exclude)
create or replace function replace_product_costs(p_product_id uuid, p_keys text[], p_costs jsonb) returns void language plpgsql as $$
declare c jsonb;
begin
  if not exists (select 1 from products where id = p_product_id) then raise exception 'Product not found' using errcode = '42501'; end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;
  for c in select * from jsonb_array_elements(p_costs) loop
    if not ((c->>'key') = any (p_keys)) then raise exception 'Cost key % is outside the keys being replaced', c->>'key'; end if;
  end loop;
  delete from product_costs where product_id = p_product_id and cost_key = any (p_keys);
  insert into product_costs (user_id, product_id, cost_key, basis, value, mode)
  select auth.uid(), p_product_id, e->>'key', e->>'basis', case when coalesce(e->>'mode', 'custom') = 'exclude' then 0 else (e->>'value')::numeric end, coalesce(e->>'mode', 'custom')
    from jsonb_array_elements(p_costs) e;
  if product_has_cost(p_product_id) then
    update order_items i set unit_cost_snapshot = product_unit_cost(p_product_id, i.unit_price), cost_pending = false
     where i.product_id = p_product_id and i.cost_pending;
  end if;
end $$;

-- ===== 6. Sync: write global-cost snapshots (see sync_upsert_orders)
create or replace function sync_upsert_orders(p_integration_id uuid, p_orders jsonb) returns jsonb language plpgsql as $$
declare v_user uuid; v_project uuid; e jsonb; it jsonb; c jsonb; v_oid uuid; is_new boolean; ref text; pid uuid; ucost numeric; pend boolean; prev jsonb; v_old text;
        ins int := 0; upd int := 0; failures jsonb := '[]'::jsonb;
begin
  select user_id, project_id into v_user, v_project from integrations where id = p_integration_id and provider = 'woocommerce' and status <> 'disconnected';
  if v_user is null then raise exception 'Integration not found or disconnected' using errcode = 'P0002'; end if;
  for e in select * from jsonb_array_elements(p_orders) loop
    begin                                                                   -- one bad order must not lose the whole batch
      select id, status into v_oid, v_old from orders where integration_id = p_integration_id and external_id = e->>'external_id';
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
      -- Global store costs are a SNAPSHOT: written when the order is new or its status changes, never rewritten while the order is simply re-read.
      -- A cost the user typed (manual) always wins.
      if is_new or v_old is distinct from (e->>'status') then
        delete from order_costs where order_id = v_oid and source = 'global'
          and cost_type <> all (coalesce(array(select x->>'type' from jsonb_array_elements(coalesce(e->'global_costs', '[]'::jsonb)) x), '{}'::text[]));
        for c in select * from jsonb_array_elements(coalesce(e->'global_costs', '[]'::jsonb)) loop
          insert into order_costs (user_id, project_id, order_id, cost_type, amount, source) values (v_user, v_project, v_oid, c->>'type', (c->>'amount')::numeric, 'global')
          on conflict (order_id, cost_type) do update set amount = excluded.amount, source = 'global' where order_costs.source in ('global', 'default');
        end loop;
      end if;
      if is_new then ins := ins + 1; else upd := upd + 1; end if;
    exception when others then
      failures := failures || jsonb_build_object('external_id', e->>'external_id', 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('inserted', ins, 'updated', upd, 'failed', failures);
end $$;

grant all on store_cost_settings to service_role;
grant select, insert, update, delete on store_cost_settings to authenticated;
notify pgrst, 'reload schema';
