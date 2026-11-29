-- Atomic order save (header + items + costs in one transaction). SECURITY INVOKER: RLS and ownership triggers apply.
-- p_items: [{product_id?, product_name, quantity, unit_price, unit_cost}]
-- p_costs: [{type, amount}]  (types: delivery, rto, return_shipping, cod_fee, gateway_fee, other); zero amounts are skipped
create or replace function save_order(p_id uuid, p_order jsonb, p_items jsonb, p_costs jsonb) returns uuid
language plpgsql as $$
declare v_id uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'An order needs at least one item'; end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;

  if p_id is null then
    insert into orders (user_id, order_ref, order_date, customer_ref, campaign_id, discount, shipping_charged, status, payment_status, refund_amount)
    values (v_uid, p_order->>'order_ref', (p_order->>'order_date')::date, nullif(p_order->>'customer_ref',''), nullif(p_order->>'campaign_id','')::uuid,
            coalesce((p_order->>'discount')::numeric,0), coalesce((p_order->>'shipping_charged')::numeric,0),
            coalesce(p_order->>'status','pending'), coalesce(p_order->>'payment_status','unpaid'), coalesce((p_order->>'refund_amount')::numeric,0))
    returning id into v_id;
  else
    update orders set order_ref = p_order->>'order_ref', order_date = (p_order->>'order_date')::date, customer_ref = nullif(p_order->>'customer_ref',''),
      campaign_id = nullif(p_order->>'campaign_id','')::uuid, discount = coalesce((p_order->>'discount')::numeric,0),
      shipping_charged = coalesce((p_order->>'shipping_charged')::numeric,0), status = coalesce(p_order->>'status','pending'),
      payment_status = coalesce(p_order->>'payment_status','unpaid'), refund_amount = coalesce((p_order->>'refund_amount')::numeric,0)
    where id = p_id and user_id = v_uid returning id into v_id;
    if v_id is null then raise exception 'Order not found' using errcode = '42501'; end if;
    delete from order_items where order_id = v_id;
    delete from order_costs where order_id = v_id;
  end if;

  insert into order_items (user_id, order_id, product_id, product_name, quantity, unit_price, unit_cost_snapshot)
  select v_uid, v_id, nullif(e->>'product_id','')::uuid, e->>'product_name', (e->>'quantity')::int, (e->>'unit_price')::numeric, coalesce((e->>'unit_cost')::numeric,0)
  from jsonb_array_elements(p_items) e;

  insert into order_costs (user_id, order_id, cost_type, amount)
  select v_uid, v_id, e->>'type', (e->>'amount')::numeric from jsonb_array_elements(p_costs) e where (e->>'amount')::numeric > 0;
  return v_id;
end $$;

-- Batch import, all-or-nothing. Orders whose order_ref already exists are skipped and reported.
-- p_orders: [{order:{...}, items:[...], costs:[...]}]
create or replace function import_orders(p_orders jsonb) returns jsonb
language plpgsql as $$
declare e jsonb; n int := 0; skipped jsonb := '[]'::jsonb; ref text;
begin
  if jsonb_typeof(p_orders) <> 'array' then raise exception 'p_orders must be a JSON array'; end if;
  for e in select * from jsonb_array_elements(p_orders) loop
    ref := e->'order'->>'order_ref';
    if exists (select 1 from orders where user_id = auth.uid() and order_ref = ref) then
      skipped := skipped || to_jsonb(ref);
    else
      perform save_order(null, e->'order', e->'items', e->'costs'); n := n + 1;
    end if;
  end loop;
  return jsonb_build_object('inserted', n, 'skipped', skipped);
end $$;
revoke all on function save_order(uuid, jsonb, jsonb, jsonb) from public, anon;
revoke all on function import_orders(jsonb) from public, anon;
grant execute on function save_order(uuid, jsonb, jsonb, jsonb) to authenticated;
grant execute on function import_orders(jsonb) to authenticated;
