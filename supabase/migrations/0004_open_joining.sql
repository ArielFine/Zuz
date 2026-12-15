-- Open joining. People who join with an invite get into the app straight away as
-- unverified ("pending") members: they can browse the board and set up their profile,
-- but can't post, offer, take, accept, vouch or take part in a swap until an admin
-- approves them. They can nudge the admins once a day.
--
-- The trust rules (tiers, rounds, who sends first, the $250 cap, receipts) are not
-- touched: approval is checked by table triggers in front of them, so every way in
-- (the app's functions or a direct insert) is covered.

------------------------------------------------------------------------------
-- Who counts as in the community
------------------------------------------------------------------------------

-- Was members and admins only. Unverified members now count too, so they can see
-- the board and the people in it. Banned people still see nothing.
create or replace function public.my_community() returns uuid
language sql stable security definer set search_path = public as $$
  select community_id from profiles
  where id = auth.uid() and role in ('pending', 'member', 'admin')
$$;

-- Approved means a member or an admin.
create function public.is_approved(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = u and role in ('member', 'admin'))
$$;

-- Everyone in the community sees who is waiting for approval, labelled unverified in the app.
create policy "see unverified neighbours" on public.profiles for select to authenticated
  using (community_id = public.my_community() and role = 'pending');

------------------------------------------------------------------------------
-- Approval is required for anything that moves money or trust
------------------------------------------------------------------------------

create function public._require_approved() returns trigger
language plpgsql security definer set search_path = public as $$
declare who uuid[]; u uuid;
begin
  if tg_table_name = 'requests' then who := array[new.user_id];
  elsif tg_table_name = 'offers' then
    who := array[new.from_user, (select user_id from requests where id = new.request_id)];
  elsif tg_table_name = 'swaps' then who := array[new.requester, new.taker];
  elsif tg_table_name = 'vouches' then who := array[new.voucher];
  elsif tg_table_name = 'swap_steps' then
    -- Ticking off a step. Background jobs (no signed-in user) are not people acting.
    if old.done_at is not null or new.done_at is null or auth.uid() is null then return new; end if;
    who := array[auth.uid()];
  end if;
  foreach u in array who loop
    if not is_approved(u) then
      if u = auth.uid() then
        raise exception 'Your account still needs admin approval before you can swap.';
      end if;
      raise exception 'That person still needs admin approval before they can swap.';
    end if;
  end loop;
  return new;
end $$;

create trigger require_approved before insert on public.requests
  for each row execute function public._require_approved();
create trigger require_approved before insert on public.offers
  for each row execute function public._require_approved();
create trigger require_approved before insert on public.swaps
  for each row execute function public._require_approved();
create trigger require_approved before insert on public.vouches
  for each row execute function public._require_approved();
create trigger require_approved before update on public.swap_steps
  for each row execute function public._require_approved();

------------------------------------------------------------------------------
-- Nudging the admins
------------------------------------------------------------------------------

create table public.nudges (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  community_id uuid not null references public.communities (id),
  created_at   timestamptz not null default now()
);
create index on public.nudges (user_id, created_at desc);
create index on public.nudges (community_id, created_at desc);

alter table public.nudges enable row level security;
create policy "admins and the nudger see nudges" on public.nudges for select to authenticated
  using (user_id = auth.uid() or (community_id = public.my_community() and public.is_admin()));
grant select on public.nudges to authenticated;

-- One nudge per person per 24 hours. Returns when they may nudge again.
create function public.nudge_admins() returns timestamptz
language plpgsql security definer set search_path = public as $$
declare p profiles; last timestamptz; hrs int;
begin
  -- Locking the profile row makes two quick taps count as one.
  select * into p from profiles where id = auth.uid() for update;
  if p.id is null then raise exception 'Join a community first'; end if;
  if p.role = 'banned' then raise exception 'An admin removed your access'; end if;
  if p.role <> 'pending' then raise exception 'You are already approved'; end if;
  select max(created_at) into last from nudges where user_id = p.id;
  if last > now() - interval '24 hours' then
    hrs := ceil(extract(epoch from (last + interval '24 hours' - now())) / 3600);
    raise exception 'You already nudged the admins today. You can nudge again in % hour%.',
      hrs, case when hrs = 1 then '' else 's' end;
  end if;
  insert into nudges (user_id, community_id) values (p.id, p.community_id);
  return now() + interval '24 hours';
end $$;

------------------------------------------------------------------------------
-- Access
------------------------------------------------------------------------------

revoke execute on function public._require_approved() from public, anon, authenticated;
revoke execute on function public.is_approved(uuid), public.nudge_admins() from public, anon;
grant execute on function public.is_approved(uuid), public.nudge_admins() to authenticated;

-- Live updates: admins see new members and nudges arrive, and people see their own approval.
-- vouches was missing from 0001's list, which made the board's live channel (requests and
-- vouches together) fail to subscribe, so new requests only showed after a reload.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.profiles, public.nudges, public.vouches;
  end if;
end $$;
