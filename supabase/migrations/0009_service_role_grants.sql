-- Andaza 0009: make the server's role independent of Supabase's default table grants.
-- Imports and credential storage run on the server with the service_role key. Some Supabase projects do not auto-grant
-- table access to service_role for tables created in the SQL editor, which shows up as "42501 permission denied for table projects".
-- These grants are idempotent and safe to run again. Browser roles (anon/authenticated) are NOT changed here.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
notify pgrst, 'reload schema';
