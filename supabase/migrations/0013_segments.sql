-- 0013: custom customer segments. Run once, after 0001-0012. Purely additive.
-- A segment is a saved rule set (AND / OR). Members are NOT stored: they are worked out from live customer data every time, so a segment can never be out of date.
begin;

create table customer_segments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (description is null or char_length(description) <= 300),
  match text not null default 'all' check (match in ('all', 'any')),
  rules jsonb not null default '[]'::jsonb check (jsonb_typeof(rules) = 'array' and jsonb_array_length(rules) between 1 and 20),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index customer_segments_name_uq on customer_segments (project_id, lower(btrim(name)));
create index customer_segments_project_idx on customer_segments (project_id);

create or replace function limit_segments() returns trigger language plpgsql as $$
begin
  new.name := btrim(new.name);
  if tg_op = 'INSERT' and (select count(*) from customer_segments where project_id = new.project_id) >= 50 then
    raise exception 'A project can have at most 50 custom segments' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger aa_limit_segments before insert or update on customer_segments for each row execute function limit_segments();
create trigger trg_customer_segments_updated before update on customer_segments for each row execute function set_updated_at();
create trigger chk_project_owner before insert or update on customer_segments for each row execute function enforce_project_owner();
create trigger chk_project_immutable before update on customer_segments for each row execute function forbid_project_change();

alter table customer_segments enable row level security;
create policy customer_segments_owner on customer_segments for all using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on customer_segments from anon;
grant select, insert, update, delete on customer_segments to authenticated;
grant all on customer_segments to service_role;

notify pgrst, 'reload schema';
commit;
