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
do $$ begin if to_regclass('public.tracking_sites') is not null then
  revoke all on tracking_sites, tracking_events, visitor_links, webhook_deliveries from anon, authenticated;
  grant select (id, project_id, integration_id, public_key, allowed_hosts, enabled, consent_mode, retention_days, created_at, updated_at) on tracking_sites to authenticated;
  grant update (enabled, consent_mode, retention_days) on tracking_sites to authenticated;
  grant select, delete on tracking_events to authenticated;
  grant select on visitor_links to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.email_connections') is not null then
  revoke all on email_connections, email_templates, email_campaigns, message_logs, email_suppressions from anon, authenticated;
  grant select (id, project_id, provider, from_email, from_name, reply_to, postal_address, status, status_detail, domain_status, last_checked_at, created_at, updated_at) on email_connections to authenticated;
  grant select, insert, update, delete on email_templates, email_campaigns to authenticated;
  grant select on message_logs, email_suppressions to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.whatsapp_connections') is not null then
  revoke all on whatsapp_connections, whatsapp_templates, whatsapp_rules, whatsapp_campaigns, whatsapp_messages from anon, authenticated;
  grant select (id, project_id, provider, waba_id, phone_number_id, display_phone, verified_name, quality_rating, tx_optin_confirmed, status, status_detail, last_checked_at, templates_synced_at, created_at, updated_at) on whatsapp_connections to authenticated;
  grant select on whatsapp_templates, whatsapp_messages to authenticated;
  grant select, insert, update, delete on whatsapp_rules, whatsapp_campaigns to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.automation_workflows') is not null then
  revoke all on automation_workflows, automation_runs, automation_logs from anon, authenticated;
  grant select on automation_workflows, automation_runs, automation_logs to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.attribution_touchpoints') is not null then
  revoke all on attribution_touchpoints from anon, authenticated;
  grant select on attribution_touchpoints to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.order_confirmations') is not null then
  revoke all on confirmation_settings, order_confirmations from anon, authenticated;
  grant select on confirmation_settings, order_confirmations to authenticated;
end if; end $$;
do $$ begin if to_regclass('public.spin_wins') is not null then
  revoke all on spin_settings, spin_wins from anon, authenticated;
  grant select (project_id, user_id, enabled, secret_set, delay_minutes, max_age_hours, template_id, params, gift_template_id, gift_params, consent_attested, created_at, updated_at) on spin_settings to authenticated;
  grant select on spin_wins to authenticated;
end if; end $$;
