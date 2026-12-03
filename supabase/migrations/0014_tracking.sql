-- 0014: customer journey tracking (CRM Phase 3). Run once, after 0001-0013. Purely additive.
-- Trust model: browser events are claims made by a public script, so they are validated and rate limited by the server and are never used for money.
-- Orders, payments and refunds come from signed WooCommerce webhooks (and the existing sync). Only the server writes events; the owner can read and delete them.
begin;

create table tracking_sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null unique references projects(id) on delete cascade,
  integration_id uuid references integrations(id) on delete set null,
  public_key text not null unique check (public_key ~ '^pk_[A-Za-z0-9]{24,48}$'),               -- identifies the store in the script; not a secret
  allowed_hosts text[] not null default '{}',                                                    -- browser events are accepted only from these websites
  enabled boolean not null default true,
  consent_mode text not null default 'required' check (consent_mode in ('required', 'not_required')),
  retention_days int not null default 365 check (retention_days between 30 and 1095),
  webhook_secret_enc text,                                                                       -- AES-256-GCM, written by the server only
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_tracking_sites_updated before update on tracking_sites for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on tracking_sites for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on tracking_sites for each row execute function forbid_project_change();

create table tracking_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  event_id text not null check (char_length(event_id) between 8 and 80),
  source text not null check (source in ('browser', 'webhook')),
  type text not null check (type in ('page_view','product_view','add_to_cart','remove_from_cart','checkout_started','checkout_abandoned','order_placed','order_completed','order_cancelled','refund_issued')),
  visitor_id text check (visitor_id is null or char_length(visitor_id) between 8 and 64),
  session_id text check (session_id is null or char_length(session_id) between 8 and 64),
  customer_id uuid references customers(id) on delete set null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  page_url text, landing_url text, referrer text,
  product_id text, product_name text, price numeric(14,2), quantity int, cart_value numeric(14,2),
  order_external_id text, key_hash text,
  utm_source text, utm_medium text, utm_campaign text, fbclid text, fbp text, fbc text,
  unique (project_id, event_id)
);
create index tracking_events_customer_idx on tracking_events (customer_id, occurred_at desc) where customer_id is not null;
create index tracking_events_visitor_idx on tracking_events (project_id, visitor_id, occurred_at);
create index tracking_events_project_time_idx on tracking_events (project_id, occurred_at desc);
create index tracking_events_order_idx on tracking_events (project_id, order_external_id) where order_external_id is not null;
create trigger chk_project_owner before insert or update on tracking_events for each row execute function enforce_project_owner();

-- a visitor becomes a known customer only through a verified order (the order key in the thank-you page URL matches the one in the signed webhook)
create table visitor_links (
  project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  visitor_id text not null,
  customer_id uuid not null references customers(id) on delete cascade,
  method text not null default 'verified_order',
  linked_at timestamptz not null default now(),
  primary key (project_id, visitor_id)
);
create index visitor_links_customer_idx on visitor_links (customer_id);

create table webhook_deliveries (
  site_id uuid not null references tracking_sites(id) on delete cascade,
  delivery_id text not null,
  received_at timestamptz not null default now(),
  primary key (site_id, delivery_id)
);

alter table tracking_sites enable row level security;
alter table tracking_events enable row level security;
alter table visitor_links enable row level security;
alter table webhook_deliveries enable row level security;
create policy tracking_sites_owner on tracking_sites for select using (user_id = auth.uid());
create policy tracking_sites_owner_update on tracking_sites for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy tracking_events_owner_read on tracking_events for select using (user_id = auth.uid());
create policy tracking_events_owner_delete on tracking_events for delete using (user_id = auth.uid());
create policy visitor_links_owner_read on visitor_links for select using (user_id = auth.uid());
revoke all on tracking_sites, tracking_events, visitor_links, webhook_deliveries from anon, authenticated;
grant select (id, project_id, integration_id, public_key, allowed_hosts, enabled, consent_mode, retention_days, created_at, updated_at) on tracking_sites to authenticated;   -- never the encrypted secret
grant update (enabled, consent_mode, retention_days) on tracking_sites to authenticated;
grant select, delete on tracking_events to authenticated;
grant select on visitor_links to authenticated;
grant all on tracking_sites, tracking_events, visitor_links, webhook_deliveries to service_role;

-- ===== Ingest (server only). p_events: array of objects. Bad events are counted and skipped; one bad event never blocks the others. Duplicates (same event id) are ignored.
create or replace function track_ingest(p_site uuid, p_source text, p_events jsonb) returns jsonb language plpgsql as $$
declare s tracking_sites; e jsonb; ins int := 0; dup int := 0; bad int := 0; v_ts timestamptz; v_cust uuid; v_vis text; n int;
begin
  select * into s from tracking_sites where id = p_site and enabled;
  if s.id is null then raise exception 'Tracking is not enabled for this site' using errcode = 'P0002'; end if;
  if p_source not in ('browser', 'webhook') then raise exception 'Invalid source'; end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 50 then raise exception 'Invalid events'; end if;
  for e in select * from jsonb_array_elements(p_events) loop
    begin
      v_ts := coalesce((e->>'ts')::timestamptz, now());
      if p_source = 'browser' and (v_ts > now() + interval '5 minutes' or v_ts < now() - interval '7 days') then v_ts := now(); end if;
      v_vis := nullif(left(e->>'visitor_id', 64), '');
      v_cust := null;
      if p_source = 'webhook' and e->>'order_id' is not null then
        select customer_id into v_cust from orders where project_id = s.project_id and integration_id = s.integration_id and external_id = e->>'order_id';
      elsif v_vis is not null then
        select customer_id into v_cust from visitor_links where project_id = s.project_id and visitor_id = v_vis;
      end if;
      insert into tracking_events (user_id, project_id, event_id, source, type, visitor_id, session_id, customer_id, occurred_at, page_url, landing_url, referrer,
               product_id, product_name, price, quantity, cart_value, order_external_id, key_hash, utm_source, utm_medium, utm_campaign, fbclid, fbp, fbc)
      values (s.user_id, s.project_id, left(e->>'event_id', 80), p_source, e->>'type', v_vis, nullif(left(e->>'session_id', 64), ''), v_cust, v_ts,
              left(e->>'url', 600), left(e->>'landing', 600), left(e->>'referrer', 600), left(e->>'product_id', 60), left(e->>'product_name', 200),
              nullif(e->>'price', '')::numeric, nullif(e->>'qty', '')::int, nullif(e->>'cart_value', '')::numeric, left(e->>'order_id', 40), left(e->>'key_hash', 64),
              left(e->>'utm_source', 120), left(e->>'utm_medium', 120), left(e->>'utm_campaign', 200), left(e->>'fbclid', 300), left(e->>'fbp', 120), left(e->>'fbc', 300))
      on conflict (project_id, event_id) do nothing;
      get diagnostics n = row_count;
      if n = 1 then ins := ins + 1; else dup := dup + 1; end if;
    exception when others then bad := bad + 1;
    end;
  end loop;
  return jsonb_build_object('inserted', ins, 'duplicates', dup, 'rejected', bad);
end $$;

-- ===== Identity link. Runs after either side of a purchase arrives. A visitor is linked only when the browser's order key hash equals the one in the signed webhook
-- for the same order, and the order belongs to a known customer. A visitor already linked to someone else stays where it is (shared devices are never merged).
create or replace function track_link_order(p_site uuid, p_order_external_id text) returns int language plpgsql as $$
declare s tracking_sites; r record; v_cust uuid; linked int := 0;
begin
  select * into s from tracking_sites where id = p_site;
  if s.id is null then return 0; end if;
  select customer_id into v_cust from orders where project_id = s.project_id and integration_id = s.integration_id and external_id = p_order_external_id;
  if v_cust is null then return 0; end if;
  for r in
    select distinct b.visitor_id from tracking_events b
     where b.project_id = s.project_id and b.order_external_id = p_order_external_id and b.source = 'browser' and b.type = 'order_placed' and b.visitor_id is not null and b.key_hash is not null
       and exists (select 1 from tracking_events w where w.project_id = s.project_id and w.order_external_id = p_order_external_id and w.source = 'webhook' and w.key_hash = b.key_hash)
  loop
    insert into visitor_links (project_id, user_id, visitor_id, customer_id) values (s.project_id, s.user_id, r.visitor_id, v_cust) on conflict do nothing;
    if exists (select 1 from visitor_links where project_id = s.project_id and visitor_id = r.visitor_id and customer_id = v_cust) then
      update tracking_events set customer_id = v_cust where project_id = s.project_id and visitor_id = r.visitor_id and customer_id is null;
      linked := linked + 1;
      -- Acquisition channel = the source of the visitor's FIRST tracked visit, but only when the customer had not bought before that visit (otherwise it would be a repeat visit, not acquisition).
      update customers c set acquisition_source = x.src, utm = jsonb_strip_nulls(jsonb_build_object('source', x.utm_source, 'medium', x.utm_medium, 'campaign', x.utm_campaign))
        from (select lower(left(coalesce(nullif(utm_source, ''), case when fbclid is not null then 'meta' end, nullif(substring(referrer from '^https?://([^/]+)'), ''), 'direct'), 120)) as src,
                     utm_source, utm_medium, utm_campaign, occurred_at
                from tracking_events where project_id = s.project_id and visitor_id = r.visitor_id order by occurred_at limit 1) x
       where c.id = v_cust and c.acquisition_source is null
         and not exists (select 1 from orders o where o.customer_id = v_cust and o.order_date < x.occurred_at::date);
    end if;
  end loop;
  return linked;
end $$;

-- ===== Retention: delete events older than each site's retention window (run by the daily cron).
create or replace function track_purge() returns int language plpgsql as $$
declare n int;
begin
  delete from tracking_events e using tracking_sites s where e.project_id = s.project_id and e.occurred_at < now() - make_interval(days => s.retention_days);
  get diagnostics n = row_count;
  delete from webhook_deliveries where received_at < now() - interval '30 days';
  return n;
end $$;

revoke all on function track_ingest(uuid, text, jsonb), track_link_order(uuid, text), track_purge() from public, anon, authenticated;
grant execute on function track_ingest(uuid, text, jsonb), track_link_order(uuid, text), track_purge() to service_role;

notify pgrst, 'reload schema';
commit;
