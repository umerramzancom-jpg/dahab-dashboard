-- Atomic replace of a product's cost lines for the given keys. SECURITY INVOKER: RLS and the
-- ownership trigger still apply, so another user's product_id is rejected.
create or replace function replace_product_costs(p_product_id uuid, p_keys text[], p_costs jsonb)
returns void language plpgsql as $$
declare c jsonb;
begin
  if not exists (select 1 from products where id = p_product_id) then
    raise exception 'Product not found' using errcode = '42501';
  end if;
  if jsonb_typeof(p_costs) <> 'array' then raise exception 'p_costs must be a JSON array'; end if;
  for c in select * from jsonb_array_elements(p_costs) loop
    if not ((c->>'key') = any (p_keys)) then
      raise exception 'Cost key % is outside the keys being replaced', c->>'key';
    end if;
  end loop;
  delete from product_costs where product_id = p_product_id and cost_key = any (p_keys);
  insert into product_costs (user_id, product_id, cost_key, basis, value)
  select auth.uid(), p_product_id, e->>'key', e->>'basis', (e->>'value')::numeric
  from jsonb_array_elements(p_costs) e;
end $$;
revoke all on function replace_product_costs(uuid, text[], jsonb) from public, anon;
grant execute on function replace_product_costs(uuid, text[], jsonb) to authenticated;
