-- A child row may only reference parents owned by the same user.
-- Trigger args are "column:parent_table" pairs. NULL references are allowed.
-- Runs as the invoker, so RLS hides other users' parents (parent not found => rejected).
create or replace function enforce_same_owner() returns trigger language plpgsql as $$
declare
  pair text; col text; parent text; pid uuid; owner uuid;
begin
  foreach pair in array tg_argv loop
    col := split_part(pair, ':', 1);
    parent := split_part(pair, ':', 2);
    pid := nullif(to_jsonb(new) ->> col, '')::uuid;
    if pid is null then continue; end if;
    execute format('select user_id from public.%I where id = $1', parent) into owner using pid;
    if owner is distinct from new.user_id then
      raise exception 'Referenced % (%) does not belong to this user', parent, col using errcode = '42501';
    end if;
  end loop;
  return new;
end $$;

create trigger chk_owner before insert or update on product_costs
  for each row execute function enforce_same_owner('product_id:products');
create trigger chk_owner before insert or update on campaigns
  for each row execute function enforce_same_owner('product_id:products');
create trigger chk_owner before insert or update on ad_sets
  for each row execute function enforce_same_owner('campaign_id:campaigns');
create trigger chk_owner before insert or update on ads
  for each row execute function enforce_same_owner('ad_set_id:ad_sets');
create trigger chk_owner before insert or update on daily_ad_metrics
  for each row execute function enforce_same_owner('campaign_id:campaigns','ad_set_id:ad_sets','ad_id:ads','product_id:products');
create trigger chk_owner before insert or update on orders
  for each row execute function enforce_same_owner('campaign_id:campaigns');
create trigger chk_owner before insert or update on order_items
  for each row execute function enforce_same_owner('order_id:orders','product_id:products');
create trigger chk_owner before insert or update on order_costs
  for each row execute function enforce_same_owner('order_id:orders');
create trigger chk_owner before insert or update on budget_plans
  for each row execute function enforce_same_owner('product_id:products');
create trigger chk_owner before insert or update on saved_reports
  for each row execute function enforce_same_owner('campaign_id:campaigns');
