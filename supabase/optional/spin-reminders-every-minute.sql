-- OPTIONAL safety net: ask Andaza to send due Spin and win reminders every minute, from inside Supabase (free).
-- The Spin plugin (1.5.0 and later) already calls Andaza back at the exact reminder time. Use this as well if the shop gets few visits at night
-- (WordPress only runs its scheduled jobs when someone visits the site).
--
-- Run in the Supabase SQL editor. Replace the two values in the first lines, then run once.
--   APP:    your Andaza address, e.g. https://www.andaza.online
--   SECRET: the same value as CRON_SECRET in Vercel. It stays inside your own database.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('andaza-spin-reminders') where exists (select 1 from cron.job where jobname = 'andaza-spin-reminders');
select cron.schedule('andaza-spin-reminders', '* * * * *', $job$
  select net.http_get(
    url := 'https://www.andaza.online/api/cron/spin',
    headers := jsonb_build_object('Authorization', 'Bearer PUT_YOUR_CRON_SECRET_HERE'),
    timeout_milliseconds := 20000);
$job$);

-- To stop it later:  select cron.unschedule('andaza-spin-reminders');
