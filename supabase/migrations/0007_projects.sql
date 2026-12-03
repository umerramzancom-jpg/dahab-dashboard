-- 0007: multi-project (multi-tenant) layer for Andaza.
-- Adds projects + plans, puts every business table under a project, moves EXISTING data into a first project per user,
-- adds integrity triggers, makes order/sample-data functions project-aware, and creates a private bucket for project logos.
-- Run once, after 0001-0006. The whole file is one transaction: if anything fails, nothing is changed.
begin;

-- ===== 1. Plans (foundation for subscriptions). The numbers below are PLACEHOLDERS: edit them or add plans freely.
create table plan_limits (
  plan text primary key,
  max_projects int not null check (max_projects > 0),
  max_integrations_per_project int not null check (max_integrations_per_project > 0)
);
insert into plan_limits (plan, max_projects, max_integrations_per_project) values ('free', 5, 4), ('pro', 25, 20), ('business', 100, 50);
alter table plan_limits enable row level security;
create policy plan_limits_read on plan_limits for select to authenticated using (true);

alter table profiles add column plan text not null default 'free' references plan_limits(plan);

-- Users must not be able to upgrade themselves, nor delete/re-create their own profile row to reset the plan.
drop policy profiles_owner on profiles;
create policy profiles_select_own on profiles for select using (id = auth.uid());
create policy profiles_update_own on profiles for update using (id = auth.uid()) with check (id = auth.uid());
create or replace function protect_profile_plan() returns trigger language plpgsql as $$
begin
  if new.plan is distinct from old.plan and current_user in ('authenticated', 'anon') then
    raise exception 'The plan can only be changed by an administrator' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger trg_profiles_protect_plan before update on profiles for each row execute function protect_profile_plan();

-- ===== 2. Projects
create table projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  website_url text check (website_url is null or (website_url ~ '^https?://[^[:space:]]+$' and char_length(website_url) <= 300)),
  business_name text check (business_name is null or char_length(business_name) <= 120),
  industry text check (industry is null or char_length(industry) <= 80),
  description text check (description is null or char_length(description) <= 1000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  timezone text not null,
  logo_path text check (logo_path is null or char_length(logo_path) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index projects_user_name_uq on projects (user_id, lower(btrim(name)));
create index projects_user_idx on projects (user_id, created_at);
alter table projects enable row level security;
create policy projects_owner on projects for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ===== 3. Put every business table under a project
do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('alter table %I add column project_id uuid references projects(id) on delete cascade', t);
  end loop;
end $$;

-- ===== 4. Move existing data: one project per user who already has data (name from their business name).
-- Time zone cannot be known, so PKR users get Asia/Karachi and everyone else UTC; both are editable in project settings.
alter table products disable trigger trg_products_updated;
alter table campaigns disable trigger trg_campaigns_updated;
alter table ad_sets disable trigger trg_ad_sets_updated;
alter table ads disable trigger trg_ads_updated;
alter table orders disable trigger trg_orders_updated;

insert into projects (user_id, name, business_name, currency, timezone)
select p.id, coalesce(nullif(btrim(p.business_name), ''), 'My business'), nullif(btrim(p.business_name), ''), p.preferred_currency,
       case when p.preferred_currency = 'PKR' then 'Asia/Karachi' else 'UTC' end
from profiles p
where exists (select 1 from products x where x.user_id = p.id) or exists (select 1 from campaigns x where x.user_id = p.id)
   or exists (select 1 from orders x where x.user_id = p.id) or exists (select 1 from budget_plans x where x.user_id = p.id)
   or exists (select 1 from saved_reports x where x.user_id = p.id) or exists (select 1 from daily_ad_metrics x where x.user_id = p.id);

do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('update %I t set project_id = (select pr.id from projects pr where pr.user_id = t.user_id)', t);
    execute format('alter table %I alter column project_id set not null', t);
  end loop;
end $$;

alter table products enable trigger trg_products_updated;
alter table campaigns enable trigger trg_campaigns_updated;
alter table ad_sets enable trigger trg_ad_sets_updated;
alter table ads enable trigger trg_ads_updated;
alter table orders enable trigger trg_orders_updated;

-- ===== 5. Uniqueness is now per project (the same SKU / order number may exist in two projects); indexes
alter table products drop constraint products_user_id_sku_key;
alter table products add constraint products_project_sku_key unique (project_id, sku);
alter table orders drop constraint orders_user_id_order_ref_key;
alter table orders add constraint orders_project_order_ref_key unique (project_id, order_ref);
create index products_project_idx on products (project_id);
create index campaigns_project_idx on campaigns (project_id);
create index orders_project_date_idx on orders (project_id, order_date);
create index metrics_project_date_idx on daily_ad_metrics (project_id, metric_date);
create index budget_plans_project_idx on budget_plans (project_id);
create index saved_reports_project_idx on saved_reports (project_id, created_at desc);

-- ===== 6. Project rules: valid time zone, logo path, plan limit, timestamps
create or replace function validate_project() returns trigger language plpgsql as $$
begin
  new.name := btrim(new.name);
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end if;
  if new.logo_path is not null and left(new.logo_path, length(new.user_id::text || '/' || new.id::text || '/')) <> new.user_id::text || '/' || new.id::text || '/' then
    raise exception 'logo_path must be inside this project''s folder' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger trg_projects_validate before insert or update on projects for each row execute function validate_project();

create or replace function enforce_project_limit() returns trigger language plpgsql as $$
declare lim int; n int;
begin
  select pl.max_projects into lim from profiles p join plan_limits pl on pl.plan = p.plan where p.id = new.user_id;
  select count(*) into n from projects where user_id = new.user_id;
  if lim is not null and n >= lim then
    raise exception 'Project limit reached for your plan (% projects)', lim using errcode = '53400';
  end if;
  return new;
end $$;
create trigger trg_projects_limit before insert on projects for each row execute function enforce_project_limit();
create trigger trg_projects_updated before update on projects for each row execute function set_updated_at();

-- ===== 7. Integrity: a row's project must be its parent's project, and must belong to the row's owner
create or replace function derive_project_id() returns trigger language plpgsql as $$
declare col text := split_part(tg_argv[0], ':', 1); parent text := split_part(tg_argv[0], ':', 2); pid uuid; pp uuid;
begin
  pid := nullif(to_jsonb(new) ->> col, '')::uuid;
  if pid is null then return new; end if;
  execute format('select project_id from public.%I where id = $1', parent) into pp using pid;
  if pp is null then raise exception 'Referenced % not found', parent using errcode = '42501'; end if;
  if new.project_id is null then new.project_id := pp;
  elsif new.project_id <> pp then raise exception 'Row belongs to a different project than its %', parent using errcode = '23514'; end if;
  return new;
end $$;
create trigger aa_derive_project before insert or update on product_costs for each row execute function derive_project_id('product_id:products');
create trigger aa_derive_project before insert or update on ad_sets for each row execute function derive_project_id('campaign_id:campaigns');
create trigger aa_derive_project before insert or update on ads for each row execute function derive_project_id('ad_set_id:ad_sets');
create trigger aa_derive_project before insert or update on order_items for each row execute function derive_project_id('order_id:orders');
create trigger aa_derive_project before insert or update on order_costs for each row execute function derive_project_id('order_id:orders');
create trigger aa_derive_project before insert or update on daily_ad_metrics for each row execute function derive_project_id('campaign_id:campaigns');

create or replace function enforce_same_project() returns trigger language plpgsql as $$
declare pair text; col text; parent text; pid uuid; pp uuid;
begin
  foreach pair in array tg_argv loop
    col := split_part(pair, ':', 1); parent := split_part(pair, ':', 2);
    pid := nullif(to_jsonb(new) ->> col, '')::uuid;
    if pid is null then continue; end if;
    execute format('select project_id from public.%I where id = $1', parent) into pp using pid;
    if pp is distinct from new.project_id then
      raise exception 'Referenced % (%) belongs to a different project', parent, col using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;
create trigger chk_project before insert or update on campaigns for each row execute function enforce_same_project('product_id:products');
create trigger chk_project before insert or update on orders for each row execute function enforce_same_project('campaign_id:campaigns');
create trigger chk_project before insert or update on order_items for each row execute function enforce_same_project('product_id:products');
create trigger chk_project before insert or update on daily_ad_metrics for each row execute function enforce_same_project('ad_set_id:ad_sets', 'ad_id:ads', 'product_id:products');
create trigger chk_project before insert or update on budget_plans for each row execute function enforce_same_project('product_id:products');
create trigger chk_project before insert or update on saved_reports for each row execute function enforce_same_project('campaign_id:campaigns');

create or replace function enforce_project_owner() returns trigger language plpgsql as $$
declare o uuid;
begin
  if new.project_id is null then raise exception 'project_id is required' using errcode = '23502'; end if;
  select user_id into o from projects where id = new.project_id;
  if o is distinct from new.user_id then raise exception 'Project does not belong to this user' using errcode = '42501'; end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('create trigger chk_project_owner before insert or update on %I for each row execute function enforce_project_owner()', t);
  end loop;
end $$;

-- A row can never be moved to another project (that would strand its related rows in the old one).
create or replace function forbid_project_change() returns trigger language plpgsql as $$
begin
  if new.project_id is distinct from old.project_id then
    raise exception 'A row cannot be moved to another project' using errcode = '23514';
  end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics','orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('create trigger chk_project_immutable before update on %I for each row execute function forbid_project_change()', t);
  end loop;
end $$;

-- ===== 8. Project-aware functions (the old signatures are replaced)
drop function save_order(uuid, jsonb, jsonb, jsonb);
drop function import_orders(jsonb);
drop function seed_sample_data();
drop function delete_sample_data();

create or replace function save_order(p_project_id uuid, p_id uuid, p_order jsonb, p_items jsonb, p_costs jsonb) returns uuid
language plpgsql as $$
declare v_id uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from projects where id = p_project_id) then raise exception 'Project not found' using errcode = '42501'; end if;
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

create or replace function import_orders(p_project_id uuid, p_orders jsonb) returns jsonb
language plpgsql as $$
declare e jsonb; n int := 0; skipped jsonb := '[]'::jsonb; ref text;
begin
  if jsonb_typeof(p_orders) <> 'array' then raise exception 'p_orders must be a JSON array'; end if;
  for e in select * from jsonb_array_elements(p_orders) loop
    ref := e->'order'->>'order_ref';
    if exists (select 1 from orders where user_id = auth.uid() and project_id = p_project_id and order_ref = ref) then
      skipped := skipped || to_jsonb(ref);
    else
      perform save_order(p_project_id, null, e->'order', e->'items', e->'costs'); n := n + 1;
    end if;
  end loop;
  return jsonb_build_object('inserted', n, 'skipped', skipped);
end $$;

create or replace function seed_sample_data(p_project_id uuid) returns jsonb language plpgsql as $$
declare
  v uuid := auth.uid();
  p3 uuid; p7 uuid; p14 uuid; c uuid; s1 uuid; s2 uuid; a1 uuid; a2 uuid; a3 uuid; a4 uuid;
  ads uuid[]; sets uuid[]; i int; d int; k int; pid uuid; price numeric; ucost numeric; dcost numeric;
  st text; pay text; refund numeric; oid uuid; sp numeric; imp numeric; clk numeric; lp numeric; pur int;
begin
  if v is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from projects where id = p_project_id) then raise exception 'Project not found' using errcode = '42501'; end if;
  if exists (select 1 from products where is_sample and project_id = p_project_id) or exists (select 1 from campaigns where is_sample and project_id = p_project_id) or exists (select 1 from orders where is_sample and project_id = p_project_id) then
    raise exception 'Sample data is already loaded. Delete it first.';
  end if;

  insert into products (user_id, project_id, name, sku, category, selling_price, is_sample) values (v, p_project_id, '[SAMPLE] Stud Earrings', 'SAMPLE-300', 'Earrings', 300, true) returning id into p3;
  insert into products (user_id, project_id, name, sku, category, selling_price, is_sample) values (v, p_project_id, '[SAMPLE] Pendant Set', 'SAMPLE-700', 'Sets', 700, true) returning id into p7;
  insert into products (user_id, project_id, name, sku, category, selling_price, is_sample) values (v, p_project_id, '[SAMPLE] Bridal Set', 'SAMPLE-1400', 'Bridal', 1400, true) returning id into p14;
  insert into product_costs (user_id, product_id, cost_key, basis, value) values
    (v,p3,'sourcing','fixed',80),(v,p3,'packaging','fixed',10),(v,p3,'insert','fixed',3),(v,p3,'delivery','fixed',120),
    (v,p7,'sourcing','fixed',220),(v,p7,'packaging','fixed',20),(v,p7,'insert','fixed',5),(v,p7,'delivery','fixed',150),(v,p7,'cod_fee','pct_order_revenue',2),(v,p7,'rto','pct_selling_price',5),
    (v,p14,'sourcing','fixed',450),(v,p14,'packaging','fixed',30),(v,p14,'insert','fixed',5),(v,p14,'delivery','fixed',180),(v,p14,'gateway_fee','pct_order_revenue',2),(v,p14,'rto','pct_selling_price',5);

  insert into campaigns (user_id, project_id, product_id, name, objective, budget_type, status, start_date, winning_multiplier, min_purchases, min_spend, min_days, is_sample)
    values (v, p_project_id, p7, '[SAMPLE] Audience Test', 'Sales', 'ABO', 'active', current_date - 13, 2, 5, 1000, 3, true) returning id into c;
  insert into ad_sets (user_id, campaign_id, name, targeting_type, audience_hypothesis, daily_budget, status) values (v, c, '[SAMPLE] Broad', 'broad', 'Broad reach finds buyers', 150, 'active') returning id into s1;
  insert into ad_sets (user_id, campaign_id, name, targeting_type, audience_hypothesis, daily_budget, status) values (v, c, '[SAMPLE] Jewelry interest', 'interest', 'Jewelry fans convert better', 150, 'active') returning id into s2;
  insert into ads (user_id, ad_set_id, name, creative_type, creative_angle, destination_url, status) values (v, s1, '[SAMPLE] Broad - Video', 'video', 'Gift idea', 'https://example.com/sample', 'active') returning id into a1;
  insert into ads (user_id, ad_set_id, name, creative_type, creative_angle, destination_url, status) values (v, s1, '[SAMPLE] Broad - UGC', 'ugc', 'Real customer', 'https://example.com/sample', 'active') returning id into a2;
  insert into ads (user_id, ad_set_id, name, creative_type, creative_angle, destination_url, status) values (v, s2, '[SAMPLE] Interest - Image', 'image', 'Everyday shine', 'https://example.com/sample', 'active') returning id into a3;
  insert into ads (user_id, ad_set_id, name, creative_type, creative_angle, destination_url, status) values (v, s2, '[SAMPLE] Interest - Testimonial', 'testimonial', 'Reviews', 'https://example.com/sample', 'active') returning id into a4;
  ads := array[a1, a2, a3, a4]; sets := array[s1, s1, s2, s2];

  for d in 0..6 loop
    for k in 1..4 loop
      sp := 60 + k * 15 + ((d * 7) % 20); imp := sp * 130; clk := floor(imp * 0.018); lp := floor(clk * 0.8); pur := (d + k) % 3;
      insert into daily_ad_metrics (user_id, metric_date, campaign_id, ad_set_id, ad_id, product_id, spend, impressions, reach, link_clicks, landing_page_views,
                                    add_to_carts, initiate_checkouts, purchases, attributed_value, rto_orders, is_sample)
      values (v, current_date - d, c, sets[k], ads[k], p7, sp, imp, floor(imp * 0.62), clk, lp, floor(lp * 0.12), floor(lp * 0.07), pur, pur * 700,
              case when pur = 2 and d % 2 = 0 then 1 else 0 end, true);
    end loop;
  end loop;

  for i in 1..24 loop
    pid := case i % 3 when 0 then p3 when 1 then p7 else p14 end;
    price := case i % 3 when 0 then 300 when 1 then 700 else 1400 end;
    ucost := case i % 3 when 0 then 93 when 1 then 245 else 485 end;
    dcost := case i % 3 when 0 then 120 when 1 then 150 else 180 end;
    st := case i % 8 when 4 then 'rto' when 5 then 'returned' when 6 then 'cancelled' when 7 then 'pending' else 'delivered' end;
    refund := case when i % 8 = 3 and price >= 700 then 100 else 0 end;
    pay := case when st = 'delivered' then (case when refund > 0 then 'partially_refunded' else 'collected' end) else 'unpaid' end;
    insert into orders (user_id, project_id, order_ref, order_date, customer_ref, campaign_id, discount, shipping_charged, status, payment_status, refund_amount, is_sample)
      values (v, p_project_id, 'SAMPLE-' || (1000 + i), current_date - (i % 14), 'sample-customer-' || i, case when i % 2 = 0 then c else null end,
              case when i % 5 = 0 then 50 else 0 end, case when i % 4 = 0 then 100 else 0 end, st, pay, refund, true) returning id into oid;
    insert into order_items (user_id, order_id, product_id, product_name, quantity, unit_price, unit_cost_snapshot)
      values (v, oid, pid, case i % 3 when 0 then '[SAMPLE] Stud Earrings' when 1 then '[SAMPLE] Pendant Set' else '[SAMPLE] Bridal Set' end, 1, price, ucost);
    if st in ('delivered','shipped','returned','rto') then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'delivery', dcost); end if;
    if st = 'rto' then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'rto', price * 0.05); end if;
    if st = 'returned' then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'return_shipping', 120); end if;
  end loop;
  return jsonb_build_object('products', 3, 'campaigns', 1, 'ad_sets', 2, 'ads', 4, 'metric_rows', 28, 'orders', 24);
end $$;

create or replace function delete_sample_data(p_project_id uuid) returns jsonb language plpgsql as $$
declare o int; m int; c int; p int;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from projects where id = p_project_id) then raise exception 'Project not found' using errcode = '42501'; end if;
  delete from orders where is_sample and user_id = auth.uid() and project_id = p_project_id; get diagnostics o = row_count;
  delete from daily_ad_metrics where is_sample and user_id = auth.uid() and project_id = p_project_id; get diagnostics m = row_count;
  delete from campaigns where is_sample and user_id = auth.uid() and project_id = p_project_id; get diagnostics c = row_count;
  delete from products where is_sample and user_id = auth.uid() and project_id = p_project_id; get diagnostics p = row_count;
  return jsonb_build_object('orders', o, 'metric_rows', m, 'campaigns', c, 'products', p);
end $$;

revoke all on function save_order(uuid, uuid, jsonb, jsonb, jsonb) from public, anon;
revoke all on function import_orders(uuid, jsonb) from public, anon;
revoke all on function seed_sample_data(uuid) from public, anon;
revoke all on function delete_sample_data(uuid) from public, anon;
grant execute on function save_order(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;
grant execute on function import_orders(uuid, jsonb) to authenticated;
grant execute on function seed_sample_data(uuid) to authenticated;
grant execute on function delete_sample_data(uuid) to authenticated;

-- ===== 9. Private bucket for project logos. Path: <user_id>/<project_id>/<file>. PNG/JPEG/WebP only, 1 MB max (no SVG).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('project-logos', 'project-logos', false, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "project logos: owner select" on storage.objects;
drop policy if exists "project logos: owner insert" on storage.objects;
drop policy if exists "project logos: owner update" on storage.objects;
drop policy if exists "project logos: owner delete" on storage.objects;
create policy "project logos: owner select" on storage.objects for select to authenticated
  using (bucket_id = 'project-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "project logos: owner insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'project-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "project logos: owner update" on storage.objects for update to authenticated
  using (bucket_id = 'project-logos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'project-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "project logos: owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'project-logos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Make the API (PostgREST) notice the new tables and functions straight away.
notify pgrst, 'reload schema';

commit;
