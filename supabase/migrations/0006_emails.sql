-- Emails. Everything about who gets which email is decided here and written to
-- email_outbox, one row per email, with a unique key so nobody gets the same email
-- twice. The send-emails Edge Function only claims rows, renders them and hands them
-- to the email provider. Emails carry names, amounts and links only: never payment
-- handles, bank details or receipts.

------------------------------------------------------------------------------
-- Preferences
------------------------------------------------------------------------------

create table public.email_prefs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  daily   boolean not null default true,   -- the morning update
  swaps   boolean not null default true,   -- "money sent to you" and "your turn" reminders
  admin   boolean not null default true,   -- admins only: new members and nudges
  token   uuid not null unique default gen_random_uuid()  -- for unsubscribe links, no sign-in needed
);
alter table public.email_prefs enable row level security;
create policy "see own email prefs" on public.email_prefs for select to authenticated
  using (user_id = auth.uid());
create policy "change own email prefs" on public.email_prefs for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select on public.email_prefs to authenticated;
grant update (daily, swaps, admin) on public.email_prefs to authenticated;

insert into public.email_prefs (user_id) select id from public.profiles on conflict do nothing;

create function public._add_email_prefs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into email_prefs (user_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger add_email_prefs after insert on public.profiles
  for each row execute function public._add_email_prefs();

------------------------------------------------------------------------------
-- Outbox, which doubles as the log of what was sent
------------------------------------------------------------------------------

create table public.email_outbox (
  id          uuid primary key default gen_random_uuid(),
  dedupe_key  text not null unique,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('new_member', 'nudge', 'money_sent', 'your_turn', 'daily')),
  list        text not null check (list in ('daily', 'swaps', 'admin')),
  ref         uuid,                       -- the swap or member it is about
  payload     jsonb not null,
  status      text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts    int not null default 0,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  sent_at     timestamptz,
  provider_id text,
  error       text
);
create index on public.email_outbox (status, created_at);
create index on public.email_outbox (kind, ref, user_id, created_at desc);
-- No policies: people can't read the outbox. Only the functions below and the server can.
alter table public.email_outbox enable row level security;

-- May this person get this kind of email right now?
create function public._can_email(u uuid, l text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles p
    join email_prefs e on e.user_id = p.id
    join auth.users au on au.id = p.id
    where p.id = u
      and coalesce(au.email, '') <> ''
      and case l when 'admin' then p.role = 'admin' and e.admin
                 when 'swaps' then p.role in ('member', 'admin') and e.swaps
                 when 'daily' then p.role in ('pending', 'member', 'admin') and e.daily
                 else false end)
$$;

-- `at` is when the job that queued it ran; the once-a-day checks compare against it.
create function public._enqueue(u uuid, k text, l text, key text, r uuid, p jsonb, at timestamptz default now())
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not _can_email(u, l) then return false; end if;
  insert into email_outbox (user_id, kind, list, dedupe_key, ref, payload, created_at)
  values (u, k, l, key, r, p, at) on conflict (dedupe_key) do nothing;
  return found;
end $$;

------------------------------------------------------------------------------
-- Emails that go out right away
------------------------------------------------------------------------------

-- Someone joined: tell every admin of that community.
create function public._email_new_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'pending' then
    perform _enqueue(a.id, 'new_member', 'admin', 'new_member:' || new.id || ':' || a.id, new.id,
      jsonb_build_object('member_name', new.display_name, 'member_area', new.area, 'community', c.name))
    from profiles a join communities c on c.id = a.community_id
    where a.community_id = new.community_id and a.role = 'admin';
  end if;
  return new;
end $$;
create trigger email_new_member after insert on public.profiles
  for each row execute function public._email_new_member();

-- An unverified member nudged: tell every admin.
create function public._email_nudge() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform _enqueue(a.id, 'nudge', 'admin', 'nudge:' || new.id || ':' || a.id, new.user_id,
    jsonb_build_object('member_name', m.display_name, 'member_area', m.area, 'joined_at', m.created_at, 'community', c.name))
  from profiles m, profiles a, communities c
  where m.id = new.user_id and a.community_id = new.community_id and a.role = 'admin' and c.id = new.community_id;
  return new;
end $$;
create trigger email_nudge after insert on public.nudges
  for each row execute function public._email_nudge();

-- Money marked as sent: ask the other person to check it arrived.
create function public._email_money_sent() returns trigger
language plpgsql security definer set search_path = public as $$
declare s swaps; to_user uuid;
begin
  if new.kind <> 'send' or old.done_at is not null or new.done_at is null then return new; end if;
  select * into s from swaps where id = new.swap_id;
  to_user := case when new.actor = s.requester then s.taker else s.requester end;
  perform _enqueue(to_user, 'money_sent', 'swaps',
    'money_sent:' || new.swap_id || ':' || new.round || ':' || new.seq, new.swap_id,
    jsonb_build_object(
      'from_name', (select display_name from profiles where id = new.actor),
      'amount', new.amount, 'currency', new.currency,
      'method', case when new.currency = 'USD' then s.usd_method else s.ils_method end,
      'round', new.round, 'rounds', s.rounds, 'swap_id', s.id));
  return new;
end $$;
create trigger email_money_sent after update on public.swap_steps
  for each row execute function public._email_money_sent();

------------------------------------------------------------------------------
-- Scheduled emails (run every hour by 0007_email_schedule.sql)
------------------------------------------------------------------------------

-- "Your turn" reminders: an active swap where nothing has happened for 24 hours.
-- At most one per person per swap in any 24 hours.
create function public.enqueue_reminders(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare s record; st record; n int := 0;
begin
  for s in
    select w.*, greatest(w.created_at, (select max(d.done_at) from swap_steps d where d.swap_id = w.id)) as last_move
    from swaps w where w.status = 'active'
  loop
    if s.last_move > p_now - interval '24 hours' then continue; end if;
    for st in
      select distinct on (x.actor) x.*
      from swap_steps x
      where x.swap_id = s.id and x.done_at is null
        and case when s.rounds > 1
              -- in order: only the first open step
              then (x.round, x.seq) = (select y.round, y.seq from swap_steps y
                                       where y.swap_id = s.id and y.done_at is null order by y.round, y.seq limit 1)
              -- one round, any order: sends, and confirms whose send is done
              else x.kind = 'send' or exists (select 1 from swap_steps y where y.swap_id = s.id
                     and y.round = x.round and y.seq = x.seq - 1 and y.done_at is not null)
            end
      order by x.actor, x.round, x.seq
    loop
      if exists (select 1 from email_outbox o where o.kind = 'your_turn' and o.ref = s.id
                 and o.user_id = st.actor and o.created_at > p_now - interval '24 hours') then
        continue;
      end if;
      if _enqueue(st.actor, 'your_turn', 'swaps',
          'your_turn:' || s.id || ':' || st.actor || ':' || to_char(p_now at time zone 'UTC', 'YYYYMMDDHH24'), s.id,
          jsonb_build_object(
            'other_name', (select display_name from profiles
                           where id = case when st.actor = s.requester then s.taker else s.requester end),
            'action', st.kind, 'amount', st.amount, 'currency', st.currency,
            'method', case when st.currency = 'USD' then s.usd_method else s.ils_method end,
            'round', st.round, 'rounds', s.rounds, 'swap_id', s.id,
            'idle_hours', floor(extract(epoch from (p_now - s.last_move)) / 3600)::int), p_now) then
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;

-- The morning update, sent once a day from 8am Israel time: open requests posted in
-- the last 24 hours that this person can see (their area first), plus new members.
-- Nothing new, no email.
create function public.enqueue_daily(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare
  local timestamp := p_now at time zone 'Asia/Jerusalem';
  u record; reqs jsonb; mems jsonb; nreq int; nmem int; n int := 0;
begin
  -- The job runs hourly; 8 to 10 gives it a few chances if one run is missed.
  if extract(hour from local) not between 8 and 10 then return 0; end if;
  for u in
    select p.id, p.community_id, p.area, c.name as community
    from profiles p join communities c on c.id = p.community_id
    where p.role in ('pending', 'member', 'admin')
  loop
    if not _can_email(u.id, 'daily') then continue; end if;
    if exists (select 1 from email_outbox o where o.dedupe_key = 'daily:' || u.id || ':' || to_char(local, 'YYYY-MM-DD')) then
      continue;
    end if;

    select count(*)::int, coalesce(jsonb_agg(j order by k) filter (where k <= 8), '[]'::jsonb)
    into nreq, reqs
    from (
      select jsonb_build_object(
               'name', rp.display_name, 'want', r.want, 'amount', r.amount - r.filled,
               'gives', round(case when r.want = 'USD' then (r.amount - r.filled) * r.rate
                                   else (r.amount - r.filled) / r.rate end, 2),
               'rate', r.rate, 'usd_methods', r.usd_methods, 'ils_methods', r.ils_methods,
               'area', coalesce(r.area, rp.area), 'near', q.near) as j,
             row_number() over (order by q.near desc, r.created_at desc) as k
      from requests r
      join profiles rp on rp.id = r.user_id
      cross join lateral (select coalesce(u.area, '') <> ''
                          and lower(trim(coalesce(r.area, rp.area, ''))) = lower(trim(u.area)) as near) q
      where r.community_id = u.community_id and r.status = 'open' and r.amount > r.filled
        and r.user_id <> u.id and rp.role in ('member', 'admin')
        and r.created_at > p_now - interval '24 hours' and r.created_at <= p_now
        and (r.visibility = 'all'
             or exists (select 1 from vouches v where v.voucher = r.user_id and v.vouchee = u.id))
    ) x;

    select count(*)::int, coalesce(jsonb_agg(j order by k) filter (where k <= 8), '[]'::jsonb)
    into nmem, mems
    from (
      select jsonb_build_object('name', m.display_name, 'area', m.area, 'unverified', m.role = 'pending') as j,
             row_number() over (order by m.created_at desc) as k
      from profiles m
      where m.community_id = u.community_id and m.id <> u.id and m.role in ('pending', 'member', 'admin')
        and m.created_at > p_now - interval '24 hours' and m.created_at <= p_now
    ) x;

    if nreq = 0 and nmem = 0 then continue; end if;
    if _enqueue(u.id, 'daily', 'daily', 'daily:' || u.id || ':' || to_char(local, 'YYYY-MM-DD'), null,
         jsonb_build_object('community', u.community, 'area', u.area, 'date', to_char(local, 'YYYY-MM-DD'),
           'requests', reqs, 'more_requests', nreq - jsonb_array_length(reqs),
           'members', mems, 'more_members', nmem - jsonb_array_length(mems))) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

create function public.zuz_hourly() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform enqueue_daily(now());
  perform enqueue_reminders(now());
end $$;

------------------------------------------------------------------------------
-- For the send-emails Edge Function (server only)
------------------------------------------------------------------------------

-- Hands out up to p_limit emails to send, most urgent first. A claim that isn't
-- finished within 10 minutes is handed out again; after 5 tries it's marked failed.
create function public.claim_emails(p_limit int default 25)
returns table (id uuid, kind text, list text, to_email text, to_name text, token uuid, payload jsonb, attempts int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  update email_outbox set status = 'failed', error = coalesce(error, 'gave up after 5 tries')
  where status = 'sending' and claimed_at < now() - interval '10 minutes' and attempts >= 5;
  update email_outbox set status = 'skipped', error = 'opted out, removed or no email address'
  where status = 'queued' and not _can_email(user_id, list);
  update email_outbox set status = 'skipped', error = 'daily update too old to send'
  where status = 'queued' and kind = 'daily' and created_at < now() - interval '12 hours';

  return query
  with c as (
    select o.id from email_outbox o
    where o.status = 'queued' or (o.status = 'sending' and o.claimed_at < now() - interval '10 minutes')
    order by case o.kind when 'money_sent' then 0 when 'your_turn' then 1 when 'daily' then 3 else 2 end, o.created_at
    limit p_limit
    for update skip locked
  )
  update email_outbox o set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
  from c, profiles p, email_prefs e, auth.users au
  where o.id = c.id and p.id = o.user_id and e.user_id = o.user_id and au.id = o.user_id
  returning o.id, o.kind, o.list, au.email::text, p.display_name, e.token, o.payload, o.attempts;
end $$;

-- p_retry: put it back in the queue (up to 5 tries). p_count = false: this try
-- doesn't count, e.g. the provider's daily limit was reached.
create function public.finish_email(p_id uuid, p_ok boolean, p_provider_id text default null,
                                    p_error text default null, p_retry boolean default true,
                                    p_count boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  update email_outbox set
    status = case when p_ok then 'sent' when p_retry and (attempts < 5 or not p_count) then 'queued' else 'failed' end,
    attempts = case when p_count or p_ok then attempts else greatest(attempts - 1, 0) end,
    sent_at = case when p_ok then now() end,
    provider_id = coalesce(p_provider_id, provider_id),
    error = case when p_ok then null else left(p_error, 500) end
  where id = p_id and status = 'sending';
end $$;

------------------------------------------------------------------------------
-- Unsubscribe links (work without signing in)
------------------------------------------------------------------------------

-- p_list: daily, swaps, admin or all. p_on = true turns it back on (the "Undo" button).
create function public.unsubscribe(p_token uuid, p_list text, p_on boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e email_prefs;
begin
  if p_list not in ('daily', 'swaps', 'admin', 'all') then raise exception 'Unknown email list'; end if;
  update email_prefs set
    daily = case when p_list in ('daily', 'all') then p_on else daily end,
    swaps = case when p_list in ('swaps', 'all') then p_on else swaps end,
    admin = case when p_list in ('admin', 'all') then p_on else admin end
  where token = p_token
  returning * into e;
  if e.user_id is null then raise exception 'This unsubscribe link is not valid anymore'; end if;
  return jsonb_build_object('list', p_list, 'on', p_on, 'daily', e.daily, 'swaps', e.swaps, 'admin', e.admin);
end $$;

------------------------------------------------------------------------------
-- Access
------------------------------------------------------------------------------

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;

revoke execute on function public._add_email_prefs(), public._can_email(uuid, text),
  public._enqueue(uuid, text, text, text, uuid, jsonb, timestamptz), public._email_new_member(), public._email_nudge(),
  public._email_money_sent(), public.enqueue_reminders(timestamptz), public.enqueue_daily(timestamptz),
  public.zuz_hourly(), public.claim_emails(int), public.finish_email(uuid, boolean, text, text, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.enqueue_reminders(timestamptz), public.enqueue_daily(timestamptz),
  public.zuz_hourly(), public.claim_emails(int), public.finish_email(uuid, boolean, text, text, boolean, boolean)
  to service_role;
grant select on public.email_outbox to service_role;

revoke execute on function public.unsubscribe(uuid, text, boolean) from public;
grant execute on function public.unsubscribe(uuid, text, boolean) to anon, authenticated, service_role;
