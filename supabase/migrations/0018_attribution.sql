-- 0018: campaign attribution and message analytics (CRM Phase 7). Run once, after 0001-0017. Purely additive: one new table and two functions.
-- Trust model: attribution rows are written only by the server. Each order has AT MOST ONE row (unique order_id), so an order can never be counted for two
-- campaigns or two channels. 'attributed' = a tracked click on a campaign link followed by this order; 'influenced' = a delivered message shortly before the order
-- with no tracked click. The two are reported separately and 'influenced' is never presented as proof.
begin;

create table attribution_touchpoints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  order_id uuid not null unique references orders(id) on delete cascade,
  customer_id uuid references customers(id) on delete set null,
  level text not null check (level in ('attributed', 'influenced')),
  channel text not null check (channel in ('email', 'whatsapp')),
  source_kind text not null check (source_kind in ('email_campaign', 'whatsapp_campaign', 'automation')),
  email_campaign_id uuid references email_campaigns(id) on delete set null,
  whatsapp_campaign_id uuid references whatsapp_campaigns(id) on delete set null,
  automation_id uuid references automation_workflows(id) on delete set null,
  touch_at timestamptz not null,                                  -- the click, or the message that was delivered
  order_at timestamptz not null,
  evidence text not null check (char_length(evidence) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (touch_at <= order_at)
);
create index attribution_project_idx on attribution_touchpoints (project_id, order_at desc);
create index attribution_email_idx on attribution_touchpoints (email_campaign_id) where email_campaign_id is not null;
create index attribution_wa_idx on attribution_touchpoints (whatsapp_campaign_id) where whatsapp_campaign_id is not null;
create index attribution_automation_idx on attribution_touchpoints (automation_id) where automation_id is not null;
create trigger trg_attribution_updated before update on attribution_touchpoints for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on attribution_touchpoints for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on attribution_touchpoints for each row execute function forbid_project_change();
alter table attribution_touchpoints enable row level security;
create policy attribution_select on attribution_touchpoints for select using (user_id = auth.uid());   -- the owner may read; nothing is writable from the browser

-- Records the source of an order. First writer wins, except that a tracked click upgrades an earlier 'influenced' row. An attributed row never changes.
-- Returns 'inserted', 'upgraded' or 'kept'.
create or replace function attribution_record(p_project uuid, p_order uuid, p_level text, p_channel text, p_kind text, p_email_campaign uuid, p_wa_campaign uuid, p_automation uuid,
  p_touch timestamptz, p_order_at timestamptz, p_evidence text) returns text language plpgsql security definer set search_path = public as $$
declare o record; ex record;
begin
  select id, user_id, customer_id into o from orders where id = p_order and project_id = p_project;
  if not found then raise exception 'Order not in this project' using errcode = '42501'; end if;
  if p_level not in ('attributed', 'influenced') then raise exception 'Bad level'; end if;
  select * into ex from attribution_touchpoints where order_id = p_order for update;
  if not found then
    insert into attribution_touchpoints (user_id, project_id, order_id, customer_id, level, channel, source_kind, email_campaign_id, whatsapp_campaign_id, automation_id, touch_at, order_at, evidence)
    values (o.user_id, p_project, p_order, o.customer_id, p_level, p_channel, p_kind, p_email_campaign, p_wa_campaign, p_automation, p_touch, p_order_at, left(p_evidence, 300))
    on conflict (order_id) do nothing;
    return 'inserted';
  end if;
  if ex.level = 'influenced' and p_level = 'attributed' then
    update attribution_touchpoints set level = 'attributed', channel = p_channel, source_kind = p_kind, email_campaign_id = p_email_campaign, whatsapp_campaign_id = p_wa_campaign, automation_id = p_automation,
      touch_at = p_touch, order_at = p_order_at, evidence = left(p_evidence, 300) where id = ex.id;
    return 'upgraded';
  end if;
  return 'kept';
end $$;

-- Message counts per campaign or automation for the Campaign analytics page. Runs as the caller, so row level security limits it to their own store.
create or replace function campaign_message_stats(p_project uuid, p_from timestamptz, p_to timestamptz)
returns table (channel text, campaign_id uuid, automation_id uuid, total bigint, sent bigint, delivered bigint, failed bigint, skipped bigint, opened bigint, clicked bigint)
language sql stable security invoker set search_path = public as $$
  select 'email'::text, m.campaign_id, m.automation_id, count(*), count(*) filter (where m.status in ('sent', 'delivered', 'bounced', 'complained')),
    count(*) filter (where m.status = 'delivered' or m.delivered_at is not null), count(*) filter (where m.status in ('failed', 'bounced', 'complained')), count(*) filter (where m.status = 'skipped'),
    count(*) filter (where m.first_opened_at is not null), count(*) filter (where m.first_clicked_at is not null)
  from message_logs m where m.project_id = p_project and (m.campaign_id is not null or m.automation_id is not null) and m.created_at >= p_from and m.created_at < p_to group by 2, 3
  union all
  select 'whatsapp'::text, w.campaign_id, w.automation_id, count(*), count(*) filter (where w.status in ('sent', 'delivered', 'read')),
    count(*) filter (where w.status in ('delivered', 'read') or w.delivered_at is not null), count(*) filter (where w.status = 'failed'), count(*) filter (where w.status = 'skipped'),
    count(*) filter (where w.status = 'read' or w.read_at is not null), 0::bigint
  from whatsapp_messages w where w.project_id = p_project and w.direction = 'out' and (w.campaign_id is not null or w.automation_id is not null) and w.occurred_at >= p_from and w.occurred_at < p_to group by 2, 3;
$$;

revoke all on function attribution_record(uuid, uuid, text, text, text, uuid, uuid, uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function attribution_record(uuid, uuid, text, text, text, uuid, uuid, uuid, timestamptz, timestamptz, text) to service_role;
revoke all on function campaign_message_stats(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function campaign_message_stats(uuid, timestamptz, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;

-- Newer Supabase projects no longer hand new tables to the API roles automatically, so say it out loud.
grant select on attribution_touchpoints to authenticated;
grant all on attribution_touchpoints to service_role;
