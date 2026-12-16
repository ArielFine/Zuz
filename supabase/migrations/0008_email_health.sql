-- Emails that can't go out should wait quietly and be visible, not fail every minute.
--
-- 1. zuz_kick_sender() now skips (returns null) when the zuz_functions_url Vault secret is
--    missing, blank, or still the placeholder from the setup steps (anything with < or >,
--    such as https://<project-ref>.supabase.co/functions/v1). Before, pg_net rejected the
--    placeholder and the zuz-send-emails job failed every minute. Emails stay queued and go
--    out as soon as the secret is right.
-- 2. email_health() lets admins see when their community's emails are stuck, so the Admin tab
--    can say so.

-- The functions address, or null if it isn't set up yet.
create or replace function public._functions_url() returns text
language plpgsql stable security definer set search_path = public as $$
declare u text;
begin
  select btrim(decrypted_secret) into u from vault.decrypted_secrets where name = 'zuz_functions_url' limit 1;
  if u is null or u !~* '^https?://[^<>[:space:]]+$' then return null; end if;
  return u;
end $$;

create or replace function public.zuz_kick_sender() returns bigint
language plpgsql security definer set search_path = public as $$
declare u text := _functions_url(); k text;
begin
  if u is null then return null; end if;  -- not set up yet: emails wait in the outbox
  select decrypted_secret into k from vault.decrypted_secrets where name = 'zuz_cron_secret';
  if k is null then return null; end if;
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

-- For the Admin tab: emails to this community that have waited over 10 minutes, and recent failures.
create or replace function public.email_health()
returns table (stuck int, oldest timestamptz, setup_missing boolean, failed int, last_error text)
language plpgsql stable security definer set search_path = public as $$
declare c uuid := my_community();
begin
  if not is_admin() then raise exception 'Only admins can do that'; end if;
  return query
  with mine as (
    select o.* from email_outbox o join profiles p on p.id = o.user_id where p.community_id = c
  )
  select
    (select count(*)::int from mine
      where (status = 'queued' and created_at < now() - interval '10 minutes')
         or (status = 'sending' and claimed_at < now() - interval '10 minutes')),
    (select min(created_at) from mine
      where (status = 'queued' and created_at < now() - interval '10 minutes')
         or (status = 'sending' and claimed_at < now() - interval '10 minutes')),
    _functions_url() is null,
    (select count(*)::int from mine where status = 'failed' and coalesce(sent_at, claimed_at, created_at) > now() - interval '24 hours'),
    (select left(error, 300) from mine where status = 'failed' and coalesce(sent_at, claimed_at, created_at) > now() - interval '24 hours'
      order by coalesce(claimed_at, created_at) desc limit 1);
end $$;

revoke execute on function public._functions_url(), public.zuz_kick_sender() from public, anon, authenticated;
revoke execute on function public.email_health() from public, anon;
grant execute on function public.email_health() to authenticated;
