-- Runs the email jobs on a schedule (Supabase Cron, i.e. pg_cron) and wakes the
-- send-emails Edge Function (via pg_net) when there is something to send.
--
-- One setting is needed after this runs, so the database knows where the function lives:
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1', 'zuz_functions_url');
-- Until then the jobs still queue emails; nothing is sent.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- A random secret the database sends with each call, so only it can trigger sending.
-- It never leaves the database: the function checks it by calling zuz_cron_ok().
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'zuz_cron_secret') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
                                'zuz_cron_secret', 'Checked by the send-emails Edge Function');
  end if;
end $$;

create function public.zuz_cron_ok(p_secret text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_secret, '') <> ''
     and p_secret = (select decrypted_secret from vault.decrypted_secrets where name = 'zuz_cron_secret')
$$;

-- Calls the function only when emails are waiting, so a quiet day costs nothing.
create function public.zuz_kick_sender() returns bigint
language plpgsql security definer set search_path = public as $$
declare u text; k text;
begin
  select decrypted_secret into u from vault.decrypted_secrets where name = 'zuz_functions_url';
  select decrypted_secret into k from vault.decrypted_secrets where name = 'zuz_cron_secret';
  if u is null or k is null then return null; end if;
  if not exists (select 1 from email_outbox
                 where status = 'queued' or (status = 'sending' and claimed_at < now() - interval '10 minutes')) then
    return null;
  end if;
  return net.http_post(
    url := rtrim(u, '/') || '/send-emails',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-zuz-cron', k),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end $$;

revoke execute on function public.zuz_cron_ok(text), public.zuz_kick_sender() from public, anon, authenticated;
grant execute on function public.zuz_cron_ok(text) to service_role;

-- Every minute: send whatever is waiting ("right away" for swap and admin emails).
select cron.schedule('zuz-send-emails', '* * * * *', 'select public.zuz_kick_sender()');
-- Every hour at :07: the morning update (goes out in the 8am Israel run) and "your turn" reminders.
select cron.schedule('zuz-hourly', '7 * * * *', 'select public.zuz_hourly()');
