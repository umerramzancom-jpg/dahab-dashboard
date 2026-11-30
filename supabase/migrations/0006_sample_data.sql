-- Clearly marked sample data for the signed-in user (names start with "[SAMPLE]", refs with SAMPLE-, rows flagged is_sample).
-- delete_sample_data() removes ONLY flagged rows. Both run as the caller (RLS applies).
create or replace function seed_sample_data() returns jsonb language plpgsql as $$
declare
  v uuid := auth.uid();
  p3 uuid; p7 uuid; p14 uuid; c uuid; s1 uuid; s2 uuid; a1 uuid; a2 uuid; a3 uuid; a4 uuid;
  ads uuid[]; sets uuid[]; i int; d int; k int; pid uuid; price numeric; ucost numeric; dcost numeric;
  st text; pay text; refund numeric; oid uuid; sp numeric; imp numeric; clk numeric; lp numeric; pur int;
begin
  if v is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if exists (select 1 from products where is_sample) or exists (select 1 from campaigns where is_sample) or exists (select 1 from orders where is_sample) then
    raise exception 'Sample data is already loaded. Delete it first.';
  end if;

  insert into products (user_id, name, sku, category, selling_price, is_sample) values (v, '[SAMPLE] Stud Earrings', 'SAMPLE-300', 'Earrings', 300, true) returning id into p3;
  insert into products (user_id, name, sku, category, selling_price, is_sample) values (v, '[SAMPLE] Pendant Set', 'SAMPLE-700', 'Sets', 700, true) returning id into p7;
  insert into products (user_id, name, sku, category, selling_price, is_sample) values (v, '[SAMPLE] Bridal Set', 'SAMPLE-1400', 'Bridal', 1400, true) returning id into p14;
  insert into product_costs (user_id, product_id, cost_key, basis, value) values
    (v,p3,'sourcing','fixed',80),(v,p3,'packaging','fixed',10),(v,p3,'insert','fixed',3),(v,p3,'delivery','fixed',120),
    (v,p7,'sourcing','fixed',220),(v,p7,'packaging','fixed',20),(v,p7,'insert','fixed',5),(v,p7,'delivery','fixed',150),(v,p7,'cod_fee','pct_order_revenue',2),(v,p7,'rto','pct_selling_price',5),
    (v,p14,'sourcing','fixed',450),(v,p14,'packaging','fixed',30),(v,p14,'insert','fixed',5),(v,p14,'delivery','fixed',180),(v,p14,'gateway_fee','pct_order_revenue',2),(v,p14,'rto','pct_selling_price',5);

  insert into campaigns (user_id, product_id, name, objective, budget_type, status, start_date, winning_multiplier, min_purchases, min_spend, min_days, is_sample)
    values (v, p7, '[SAMPLE] Audience Test', 'Sales', 'ABO', 'active', current_date - 13, 2, 5, 1000, 3, true) returning id into c;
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
    insert into orders (user_id, order_ref, order_date, customer_ref, campaign_id, discount, shipping_charged, status, payment_status, refund_amount, is_sample)
      values (v, 'SAMPLE-' || (1000 + i), current_date - (i % 14), 'sample-customer-' || i, case when i % 2 = 0 then c else null end,
              case when i % 5 = 0 then 50 else 0 end, case when i % 4 = 0 then 100 else 0 end, st, pay, refund, true) returning id into oid;
    insert into order_items (user_id, order_id, product_id, product_name, quantity, unit_price, unit_cost_snapshot)
      values (v, oid, pid, case i % 3 when 0 then '[SAMPLE] Stud Earrings' when 1 then '[SAMPLE] Pendant Set' else '[SAMPLE] Bridal Set' end, 1, price, ucost);
    if st in ('delivered','shipped','returned','rto') then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'delivery', dcost); end if;
    if st = 'rto' then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'rto', price * 0.05); end if;
    if st = 'returned' then insert into order_costs (user_id, order_id, cost_type, amount) values (v, oid, 'return_shipping', 120); end if;
  end loop;
  return jsonb_build_object('products', 3, 'campaigns', 1, 'ad_sets', 2, 'ads', 4, 'metric_rows', 28, 'orders', 24);
end $$;

create or replace function delete_sample_data() returns jsonb language plpgsql as $$
declare o int; m int; c int; p int;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  delete from orders where is_sample and user_id = auth.uid(); get diagnostics o = row_count;
  delete from daily_ad_metrics where is_sample and user_id = auth.uid(); get diagnostics m = row_count;
  delete from campaigns where is_sample and user_id = auth.uid(); get diagnostics c = row_count;
  delete from products where is_sample and user_id = auth.uid(); get diagnostics p = row_count;
  return jsonb_build_object('orders', o, 'metric_rows', m, 'campaigns', c, 'products', p);
end $$;
revoke all on function seed_sample_data() from public, anon; revoke all on function delete_sample_data() from public, anon;
grant execute on function seed_sample_data() to authenticated; grant execute on function delete_sample_data() to authenticated;
