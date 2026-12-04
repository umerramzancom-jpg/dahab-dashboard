-- 0021: Reset a spin win. Run once, after 0001-0020. Purely additive (two new columns, one new function, one function replaced with the same behaviour plus reset support).
-- "Reset" puts a win back to waiting so its reminder goes out again, optionally with a corrected code or a new expiry. A win that already led to an order cannot be reset.
begin;

alter table spin_wins add column if not exists reset_count int not null default 0 check (reset_count between 0 and 5);
alter table spin_wins add column if not exists reset_at timestamptz;

-- Same as before, except: the "too old" rule counts from the reset (so a reset win is not instantly expired again), and the reset number is returned
-- so the server can give each re-sent reminder its own message key (otherwise the queue would treat it as the first one and skip it).
create or replace function spin_prepare(p_id uuid) returns jsonb language plpgsql as $$
declare w spin_wins; s spin_settings; cu customers; v_order uuid; v_tpl uuid; v_params text[];
begin
  select * into w from spin_wins where id = p_id for update;
  if w.id is null then return jsonb_build_object('action', 'none'); end if;
  if w.status <> 'waiting' then return jsonb_build_object('action', 'none'); end if;
  select * into s from spin_settings where project_id = w.project_id;
  if s.project_id is null or not s.enabled then return jsonb_build_object('action', 'wait'); end if;
  if w.remind_at > now() then return jsonb_build_object('action', 'wait'); end if;
  select id into v_order from orders where customer_id = w.customer_id and customer_id is not null and status <> 'cancelled' and created_at >= w.created_at and order_date >= (w.won_at at time zone 'UTC')::date - 1 order by created_at limit 1;
  if v_order is not null then update spin_wins set status = 'converted', order_id = v_order, converted_at = now(), detail = 'Ordered before the reminder was due.' where id = w.id; return jsonb_build_object('action', 'converted'); end if;
  if now() - greatest(w.won_at, coalesce(w.reset_at, w.won_at)) > make_interval(hours => s.max_age_hours) then update spin_wins set status = 'expired', detail = 'Too late to remind.' where id = w.id; return jsonb_build_object('action', 'expired'); end if;
  if w.expires_at is not null and w.expires_at <= now() then update spin_wins set status = 'expired', detail = 'The prize had already expired.' where id = w.id; return jsonb_build_object('action', 'expired'); end if;
  v_tpl := case when w.kind = 'gift' and s.gift_template_id is not null then s.gift_template_id else s.template_id end;
  v_params := case when w.kind = 'gift' and s.gift_template_id is not null then s.gift_params else s.params end;
  if v_tpl is null then update spin_wins set status = 'failed', detail = 'No reminder template is chosen in the settings.' where id = w.id; return jsonb_build_object('action', 'failed'); end if;
  select * into cu from customers where id = w.customer_id;
  return jsonb_build_object('action', 'send', 'project_id', w.project_id, 'customer_id', w.customer_id, 'template_id', v_tpl, 'params', to_jsonb(v_params), 'customer_name', cu.name,
    'prize_name', w.prize_name, 'kind', w.kind, 'coupon_code', w.coupon_code, 'expires_at', w.expires_at, 'shop_url', w.shop_url, 'reset_count', w.reset_count);
end $$;

-- Puts a win back to "waiting". A new code and/or expiry may be given (null keeps what is there; an empty code is refused by the server before this is called).
-- At most 3 resets per win, so nobody can be messaged over and over. Wins that led to an order are final.
create or replace function spin_reset(p_id uuid, p_user uuid, p_coupon text, p_expires timestamptz, p_set_expires boolean, p_delay_minutes int) returns jsonb language plpgsql as $$
declare w spin_wins; v_n int;
begin
  select * into w from spin_wins where id = p_id and user_id = p_user for update;
  if w.id is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if w.status in ('converted', 'recovered') then return jsonb_build_object('ok', false, 'reason', 'ordered'); end if;
  v_n := case when w.status = 'waiting' then w.reset_count else w.reset_count + 1 end;
  if v_n > 3 then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
  -- a win that is still waiting keeps its own reminder time unless a delay is given; one that was already handled is due again after the delay
  update spin_wins set status = 'waiting', reset_count = v_n, reset_at = case when w.status = 'waiting' then reset_at else now() end, reminded_at = null,
         detail = case when w.status = 'waiting' then 'Edited by you.' else 'Reset by you.' end,
         coupon_code = coalesce(left(nullif(trim(p_coupon), ''), 64), coupon_code), expires_at = case when p_set_expires then p_expires else expires_at end,
         remind_at = case when w.status = 'waiting' and p_delay_minutes is null then remind_at else now() + make_interval(mins => greatest(0, least(coalesce(p_delay_minutes, 0), 2880))) end
   where id = w.id;
  return jsonb_build_object('ok', true, 'reset_count', v_n);
end $$;

revoke all on function spin_prepare(uuid), spin_reset(uuid, uuid, text, timestamptz, boolean, int) from public, anon, authenticated;
grant execute on function spin_prepare(uuid), spin_reset(uuid, uuid, text, timestamptz, boolean, int) to service_role;

notify pgrst, 'reload schema';
commit;
