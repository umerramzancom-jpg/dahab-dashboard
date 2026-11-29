-- LOCAL TEST ONLY: mimic Supabase's default grants (RLS, not grants, is what protects the data).
grant usage on schema public to anon, authenticated;
grant all on all tables in schema public to anon, authenticated;
grant all on all sequences in schema public to anon, authenticated;
