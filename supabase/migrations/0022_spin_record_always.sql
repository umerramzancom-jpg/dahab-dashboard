-- 0022: Spin and win keeps a record of every prize even while reminders are switched off. Run once, after 0001-0021. Purely additive (one function replaced).
-- Before, a win that arrived while "Remind winners who do not order" was off was silently dropped, so the page looked empty. Now it is listed as "Not sent",
-- shows on the customer profile, and nobody is messaged or subscribed to anything until you switch reminders on.
begin;

create or replace function spin_record(p_project uuid, p_external text, p_phone text, p_prize_name text, p_kind text, p_prize_value numeric, p_coupon text, p_expires timestamptz, p_shop_url text, p_won_at timestamptz)
returns jsonb language plpgsql as $$
declare s spin_settings; v_int uuid; v_c uuid; cu customers; v_won timestamptz; v_id uuid; v_status text := 'waiting'; v_detail text; v_remind timestamptz;
begin
  select * into s from spin_settings where project_id = p_project;
  if s.project_id is null then return jsonb_build_object('recorded', false, 'reason', 'off'); end if;                 -- no secret yet: nothing to record
  -- switched off in Andaza: the win is still recorded and listed (so nothing seems to go missing), but the person is never messaged
  if p_kind not in ('discount', 'shipping', 'gift') then p_kind := 'discount'; end if;
  select id into v_int from integrations where project_id = p_project and provider = 'woocommerce' and status <> 'disconnected' order by created_at limit 1;
  if v_int is null then return jsonb_build_object('recorded', false, 'reason', 'no_store'); end if;
  select customer_id into v_c from customer_identities where project_id = p_project and integration_id = v_int and kind = 'phone' and value = p_phone;
  if v_c is null then
    insert into customers (user_id, project_id, integration_id, source, phone, phone_normalized) values (s.user_id, p_project, v_int, 'woocommerce', p_phone, p_phone) returning id into v_c;
    insert into customer_identities (user_id, project_id, integration_id, customer_id, kind, value) values (s.user_id, p_project, v_int, v_c, 'phone', p_phone) on conflict do nothing;
  end if;
  select * into cu from customers where id = v_c;
  if s.enabled and s.consent_attested and cu.whatsapp_marketing_consent = 'unknown' then
    update customers set whatsapp_marketing_consent = 'subscribed', whatsapp_consent_source = 'spin_wheel' where id = v_c;       -- the log trigger records who/when
    cu.whatsapp_marketing_consent := 'subscribed';
  end if;
  v_won := least(coalesce(p_won_at, now()), now());
  v_remind := greatest(v_won, now() - interval '5 minutes') + make_interval(mins => s.delay_minutes);
  if not s.enabled then v_status := 'skipped'; v_detail := 'Reminders were switched off when this prize was won.';
  elsif cu.whatsapp_marketing_consent = 'unsubscribed' then v_status := 'skipped'; v_detail := 'This person opted out of WhatsApp messages.';
  elsif cu.whatsapp_marketing_consent <> 'subscribed' then v_status := 'skipped'; v_detail := 'No permission to message this number yet. Confirm the popup consent in the settings.';
  elsif p_expires is not null and p_expires <= v_remind then v_status := 'skipped'; v_detail := 'The prize expires before the reminder is due.';
  end if;
  insert into spin_wins (user_id, project_id, external_id, customer_id, phone, prize_name, kind, prize_value, coupon_code, expires_at, shop_url, won_at, remind_at, status, detail)
  values (s.user_id, p_project, left(p_external, 64), v_c, p_phone, left(p_prize_name, 191), p_kind, p_prize_value, left(nullif(p_coupon, ''), 64), p_expires, left(p_shop_url, 300), v_won, v_remind, v_status, v_detail)
  on conflict (project_id, external_id) do nothing returning id into v_id;
  if v_id is null then return jsonb_build_object('recorded', false, 'reason', 'duplicate'); end if;
  return jsonb_build_object('recorded', true, 'id', v_id, 'status', v_status);
end $$;

revoke all on function spin_record(uuid, text, text, text, text, numeric, text, timestamptz, text, timestamptz) from public, anon, authenticated;
grant execute on function spin_record(uuid, text, text, text, text, numeric, text, timestamptz, text, timestamptz) to service_role;
notify pgrst, 'reload schema';
commit;
