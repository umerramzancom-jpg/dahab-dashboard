-- DAHAB schema. Every user-owned table has user_id + owner-only RLS.
-- Run in the Supabase SQL editor, or with `supabase db push`.
create extension if not exists pgcrypto;

create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  business_name text,
  preferred_currency text not null default 'PKR' check (char_length(preferred_currency) = 3),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Profile row is created automatically on signup (name sent as user metadata full_name).
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''), coalesce(new.email, ''));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

create table products (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  sku text,
  category text,
  selling_price numeric(14,2) not null check (selling_price >= 0),
  image_url text,
  status text not null default 'active' check (status in ('active','inactive')),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, sku)
);

-- One row per cost type per product: the same expense cannot be entered twice.
create table product_costs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  cost_key text not null check (cost_key in (
    'sourcing','packaging','insert','delivery','cod_fee','gateway_fee','refund_provision',
    'rto','return_shipping','rent','utilities','other')),
  label text,
  basis text not null check (basis in ('fixed','pct_selling_price','pct_order_revenue')),
  value numeric(14,4) not null check (value >= 0),
  created_at timestamptz not null default now(),
  unique (product_id, cost_key)
);

create table campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  name text not null,
  objective text,
  budget_type text not null default 'ABO' check (budget_type in ('ABO','CBO')),
  status text not null default 'draft' check (status in ('draft','active','paused','completed')),
  start_date date,
  end_date date,
  winning_multiplier numeric(6,3) not null default 2 check (winning_multiplier > 0),
  min_purchases int not null default 10 check (min_purchases >= 0),
  min_spend numeric(14,2) not null default 0 check (min_spend >= 0),
  min_days int not null default 3 check (min_days >= 0),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table ad_sets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  name text not null,
  audience_hypothesis text,
  targeting_type text check (targeting_type in ('interest','broad','lookalike','age','geographic','custom')),
  audience_description text,
  daily_budget numeric(14,2) check (daily_budget >= 0),
  start_date date,
  end_date date,
  status text not null default 'draft' check (status in ('draft','active','paused','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table ads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ad_set_id uuid not null references ad_sets(id) on delete cascade,
  name text not null,
  creative_type text check (creative_type in ('video','image','carousel','ugc','testimonial','demo')),
  creative_angle text,
  primary_text text,
  headline text,
  destination_url text,
  status text not null default 'draft' check (status in ('draft','active','paused','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Meta-ATTRIBUTED figures only. Collected revenue lives in orders.
create table daily_ad_metrics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  metric_date date not null,
  campaign_id uuid references campaigns(id) on delete cascade,
  ad_set_id uuid references ad_sets(id) on delete cascade,
  ad_id uuid references ads(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  spend numeric(14,2) not null default 0 check (spend >= 0),
  impressions bigint not null default 0 check (impressions >= 0),
  reach bigint not null default 0 check (reach >= 0),
  link_clicks bigint not null default 0 check (link_clicks >= 0),
  landing_page_views bigint not null default 0 check (landing_page_views >= 0),
  add_to_carts int not null default 0 check (add_to_carts >= 0),
  initiate_checkouts int not null default 0 check (initiate_checkouts >= 0),
  purchases int not null default 0 check (purchases >= 0),
  attributed_value numeric(14,2) not null default 0 check (attributed_value >= 0),
  refunds numeric(14,2) not null default 0 check (refunds >= 0),
  cancelled_orders int not null default 0 check (cancelled_orders >= 0),
  rto_orders int not null default 0 check (rto_orders >= 0),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  check (campaign_id is not null or ad_set_id is not null or ad_id is not null)
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_ref text not null,
  order_date date not null,
  customer_ref text,
  campaign_id uuid references campaigns(id) on delete set null,
  discount numeric(14,2) not null default 0 check (discount >= 0),
  shipping_charged numeric(14,2) not null default 0 check (shipping_charged >= 0),
  status text not null default 'pending'
    check (status in ('pending','confirmed','shipped','delivered','cancelled','returned','rto')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','collected','refunded','partially_refunded')),
  refund_amount numeric(14,2) not null default 0 check (refund_amount >= 0),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, order_ref)
);

create table order_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  product_name text not null,
  quantity int not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  -- sourcing + packaging + insert at time of sale, so later cost edits don't rewrite history
  unit_cost_snapshot numeric(14,2) not null default 0 check (unit_cost_snapshot >= 0)
);

-- Actual incurred order costs (delivery, RTO, return shipping...). One row per type: no double counting.
create table order_costs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  cost_type text not null check (cost_type in ('delivery','rto','return_shipping','cod_fee','gateway_fee','other')),
  amount numeric(14,2) not null check (amount >= 0),
  unique (order_id, cost_type)
);

create table budget_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  name text not null,
  ad_sets int not null check (ad_sets > 0),
  ads_per_ad_set int not null check (ads_per_ad_set > 0),
  daily_budget_per_ad_set numeric(14,2) not null check (daily_budget_per_ad_set >= 0),
  testing_days int not null check (testing_days > 0),
  used_heuristic boolean not null default false,
  created_at timestamptz not null default now()
);

-- Frozen inputs + results so historical reports never change retroactively.
create table saved_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign_id uuid references campaigns(id) on delete set null,
  title text not null,
  kind text not null default 'calculation',
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

-- Indexes
create index on products(user_id);
create index on product_costs(product_id);
create index on campaigns(user_id);
create index on ad_sets(campaign_id);
create index on ads(ad_set_id);
create index on daily_ad_metrics(user_id, metric_date);
create index on daily_ad_metrics(campaign_id);
create index on orders(user_id, order_date);
create index on order_items(order_id);
create index on order_costs(order_id);
create index on budget_plans(user_id);
create index on saved_reports(user_id);

-- updated_at triggers
do $$ declare t text; begin
  foreach t in array array['profiles','products','campaigns','ad_sets','ads','orders'] loop
    execute format('create trigger trg_%1$s_updated before update on %1$s
                    for each row execute function set_updated_at()', t);
  end loop;
end $$;

-- Row Level Security: owner-only on everything
alter table profiles enable row level security;
create policy profiles_owner on profiles for all
  using (id = auth.uid()) with check (id = auth.uid());

do $$ declare t text; begin
  foreach t in array array['products','product_costs','campaigns','ad_sets','ads','daily_ad_metrics',
    'orders','order_items','order_costs','budget_plans','saved_reports'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %1$s_owner on %1$I for all
                    using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- KNOWN GAP (fix in stage 2): a user could insert a child row (e.g. an ad) whose parent_id points
-- at another user's parent. They still could not READ it, but stage 2 adds composite FKs/triggers
-- so child.user_id must equal parent.user_id.
