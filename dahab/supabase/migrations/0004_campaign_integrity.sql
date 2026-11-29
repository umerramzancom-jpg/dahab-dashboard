-- Date sanity
alter table campaigns add constraint campaigns_dates_chk check (end_date is null or start_date is null or end_date >= start_date);
alter table ad_sets   add constraint ad_sets_dates_chk   check (end_date is null or start_date is null or end_date >= start_date);

-- One metrics row per entity (ad, else ad set, else campaign) per day: prevents double entry.
create unique index daily_ad_metrics_entity_day_uq
  on daily_ad_metrics (user_id, metric_date, (coalesce(ad_id, ad_set_id, campaign_id)));

-- Hierarchy must be consistent: ad -> ad set -> campaign, all filled in and matching.
create or replace function check_metric_hierarchy() returns trigger language plpgsql as $$
declare v uuid;
begin
  if new.ad_id is not null then
    if new.ad_set_id is null then raise exception 'ad_set_id is required when ad_id is set'; end if;
    select ad_set_id into v from ads where id = new.ad_id;
    if v is distinct from new.ad_set_id then raise exception 'ad does not belong to that ad set'; end if;
  end if;
  if new.ad_set_id is not null then
    if new.campaign_id is null then raise exception 'campaign_id is required when ad_set_id is set'; end if;
    select campaign_id into v from ad_sets where id = new.ad_set_id;
    if v is distinct from new.campaign_id then raise exception 'ad set does not belong to that campaign'; end if;
  end if;
  return new;
end $$;
create trigger chk_hierarchy before insert or update on daily_ad_metrics
  for each row execute function check_metric_hierarchy();
