-- LOCAL TEST ONLY: mimic Supabase's default grants (RLS, not grants, is what protects the data).
grant usage on schema public to anon, authenticated;
grant all on all tables in schema public to anon, authenticated;
grant all on all sequences in schema public to anon, authenticated;
-- the service role has full access to everything it is granted on real Supabase too
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
-- keep the intended restrictions even though the blanket grants above ran last (mirrors Supabase, where migrations run after default grants)
revoke insert, update, delete on integrations, sync_runs from anon, authenticated;
revoke all on integration_secrets, rate_limits from anon, authenticated;
do $$ begin if to_regclass('public.meta_oauth_sessions') is not null then execute 'revoke all on meta_oauth_sessions from anon, authenticated'; end if; end $$;
