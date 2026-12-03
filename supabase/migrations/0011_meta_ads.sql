-- 0011: Meta Ads integration (campaign-level daily insights). Run once, after 0001-0010. One transaction: all or nothing.
-- Design: same trust model as WooCommerce. Credentials (the Meta access token) are encrypted by the application and unreadable through the
-- public API; imported campaigns and their daily figures can only be written by the server; users keep control of what is theirs to decide
-- (which product a campaign promotes, their own winner rules, and the refund / cancel / RTO counts Meta does not know about).
begin;

-- ===== 1. A second provider
do $$ declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'integrations'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%provider%' loop
    execute format('alter table integrations drop constraint %I', c);
  end loop;
end $$;
alter table integrations add constraint integrations_provider_check check (provider in ('woocommerce', 'meta_ads'));

-- ===== 2. Pending sign-ins: between "Meta sent the user back" and "the user picked an ad account" the token lives here, encrypted,
-- for a few minutes. Server only (no policies, no grants to the public roles).
create table meta_oauth_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  integration_id uuid references integrations(id) on delete cascade,      -- set when this sign-in renews an existing connection
  ciphertext text not null,                                               -- AES-256-GCM: token, expiry, the ad accounts the user may choose from
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index meta_oauth_sessions_user_idx on meta_oauth_sessions (user_id, expires_at);
alter table meta_oauth_sessions enable row level security;
revoke all on meta_oauth_sessions from anon, authenticated;
grant all on meta_oauth_sessions to service_role;

-- ===== 3. Where imported campaigns and figures came from
alter table campaigns add column source text not null default 'manual' check (source in ('manual', 'meta')),
  add column integration_id uuid references integrations(id) on delete set null,       -- disconnecting never deletes imported history
  add column external_id text, add column last_synced_at timestamptz,
  add column daily_budget numeric(14,2) check (daily_budget is null or daily_budget >= 0);
create unique index campaigns_integration_external_uq on campaigns (integration_id, external_id) where integration_id is not null and external_id is not null;
alter table daily_ad_metrics add column source text not null default 'manual' check (source in ('manual', 'meta')),
  add column integration_id uuid references integrations(id) on delete set null, add column external_id text;
create index metrics_integration_idx on daily_ad_metrics (integration_id) where integration_id is not null;

-- Imported campaigns: the user may choose the product and their own winner rules. Everything else belongs to Meta.
create trigger chk_imported before insert or update or delete on campaigns
  for each row execute function protect_imported_row('product_id', 'winning_multiplier', 'min_purchases', 'min_spend', 'min_days');
-- Imported daily rows: the user may add what Meta cannot know (refunds, cancellations, RTO) and re-assign the product.
create trigger chk_imported before insert or update or delete on daily_ad_metrics
  for each row execute function protect_imported_row('product_id', 'refunds', 'cancelled_orders', 'rto_orders');

-- Linking an imported campaign to a product also links its imported daily rows, so product-level profitability sees the spend.
create or replace function propagate_campaign_product() returns trigger language plpgsql as $$
begin
  if new.product_id is distinct from old.product_id then
    update daily_ad_metrics set product_id = new.product_id where campaign_id = new.id and source = 'meta' and ad_id is null and ad_set_id is null;
  end if;
  return new;
end $$;
create trigger trg_campaign_product after update of product_id on campaigns for each row execute function propagate_campaign_product();

-- ===== 4. Synchronisation (server only). One call carries campaigns and/or daily rows for one page of Meta results.
-- Every row is applied on its own: one bad row is reported, never loses the page. Re-running the same page changes nothing.
create or replace function sync_upsert_meta(p_integration_id uuid, p_campaigns jsonb, p_insights jsonb) returns jsonb language plpgsql as $$
declare v_user uuid; v_project uuid; e jsonb; v_cid uuid; v_prod uuid; v_src text; v_mid uuid;
        c_ins int := 0; c_upd int := 0; m_ins int := 0; m_upd int := 0; m_skip int := 0; failures jsonb := '[]'::jsonb;
begin
  select user_id, project_id into v_user, v_project from integrations where id = p_integration_id and provider = 'meta_ads' and status <> 'disconnected';
  if v_user is null then raise exception 'Integration not found or disconnected' using errcode = 'P0002'; end if;

  for e in select * from jsonb_array_elements(coalesce(p_campaigns, '[]'::jsonb)) loop
    begin
      update campaigns set name = left(e->>'name', 300), objective = nullif(e->>'objective', ''), status = e->>'status', budget_type = e->>'budget_type',
             daily_budget = nullif(e->>'daily_budget', '')::numeric, start_date = nullif(e->>'start_date', '')::date, last_synced_at = now()
       where integration_id = p_integration_id and external_id = e->>'external_id';
      if found then c_upd := c_upd + 1;
      else
        insert into campaigns (user_id, project_id, name, objective, budget_type, status, start_date, daily_budget, source, integration_id, external_id, last_synced_at)
        values (v_user, v_project, left(e->>'name', 300), nullif(e->>'objective', ''), e->>'budget_type', e->>'status', nullif(e->>'start_date', '')::date,
                nullif(e->>'daily_budget', '')::numeric, 'meta', p_integration_id, e->>'external_id', now());
        c_ins := c_ins + 1;
      end if;
    exception when others then
      if jsonb_array_length(failures) < 10 then failures := failures || jsonb_build_object('external_id', e->>'external_id', 'error', sqlerrm); end if;
    end;
  end loop;

  for e in select * from jsonb_array_elements(coalesce(p_insights, '[]'::jsonb)) loop
    begin
      select id, product_id into v_cid, v_prod from campaigns where integration_id = p_integration_id and external_id = e->>'campaign_external_id';
      if v_cid is null then                                                 -- a campaign that has results but was not in the campaign list (deleted or archived since)
        insert into campaigns (user_id, project_id, name, budget_type, status, source, integration_id, external_id, last_synced_at)
        values (v_user, v_project, left(coalesce(nullif(e->>'campaign_name', ''), 'Meta campaign ' || (e->>'campaign_external_id')), 300), 'ABO', 'completed', 'meta', p_integration_id, e->>'campaign_external_id', now())
        returning id into v_cid;
        v_prod := null; c_ins := c_ins + 1;
      end if;
      select id, source into v_mid, v_src from daily_ad_metrics where user_id = v_user and metric_date = (e->>'date')::date and campaign_id = v_cid and ad_set_id is null and ad_id is null;
      if v_mid is not null and v_src <> 'meta' then m_skip := m_skip + 1; continue; end if;     -- a figure the user typed for this campaign and day is never replaced
      if v_mid is not null then
        update daily_ad_metrics set spend = (e->>'spend')::numeric, impressions = (e->>'impressions')::bigint, reach = (e->>'reach')::bigint, link_clicks = (e->>'link_clicks')::bigint,
               landing_page_views = (e->>'landing_page_views')::bigint, add_to_carts = (e->>'add_to_carts')::int, initiate_checkouts = (e->>'initiate_checkouts')::int,
               purchases = (e->>'purchases')::int, attributed_value = (e->>'attributed_value')::numeric
         where id = v_mid;                                                   -- refunds / cancellations / RTO are the user's, never touched
        m_upd := m_upd + 1;
      else
        insert into daily_ad_metrics (user_id, project_id, metric_date, campaign_id, product_id, spend, impressions, reach, link_clicks, landing_page_views, add_to_carts, initiate_checkouts, purchases, attributed_value, source, integration_id, external_id)
        values (v_user, v_project, (e->>'date')::date, v_cid, v_prod, (e->>'spend')::numeric, (e->>'impressions')::bigint, (e->>'reach')::bigint, (e->>'link_clicks')::bigint,
                (e->>'landing_page_views')::bigint, (e->>'add_to_carts')::int, (e->>'initiate_checkouts')::int, (e->>'purchases')::int, (e->>'attributed_value')::numeric,
                'meta', p_integration_id, e->>'campaign_external_id');
        m_ins := m_ins + 1;
      end if;
    exception when others then
      if jsonb_array_length(failures) < 10 then failures := failures || jsonb_build_object('external_id', (e->>'campaign_external_id') || ' ' || (e->>'date'), 'error', sqlerrm); end if;
    end;
  end loop;
  return jsonb_build_object('campaigns_inserted', c_ins, 'campaigns_updated', c_upd, 'metrics_inserted', m_ins, 'metrics_updated', m_upd, 'metrics_skipped_manual', m_skip, 'failed', failures);
end $$;
revoke all on function sync_upsert_meta(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function sync_upsert_meta(uuid, jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
