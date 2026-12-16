-- Multiple communities. A person can belong to several communities, with a role in each
-- (unverified, member, admin or banned). Approval in one community says nothing about another.
--
-- What moves where:
--   * community_members holds each person's role per community. profiles.community_id and
--     profiles.role from 0001 are no longer used (left in place so 0001 doesn't change).
--   * profiles is the person: name, area, payment and bank details, the same everywhere.
--   * communities get a short description and a Listed switch (default: unlisted). Listed
--     communities show in Browse, where anyone signed in can ask to join.
--   * swaps carry the community of their request.
--
-- Who sees what:
--   * Approved members, and unverified people who joined with an invite link, see their
--     community's board and members. People who asked to join from Browse see nothing of it
--     until an admin approves them.
--   * Members lists show names only, and only to people inside that community.
--
-- Trust rules: tiers, rounds, the $250 cap, who sends first and receipts are unchanged.
-- "I know them" (a vouch) is given to someone you share a community with, and then counts in
-- every community you are both in, as long as you are both approved in at least one community
-- together. If that stops being true (someone is banned or leaves), the vouch stops counting.
-- Finished swaps are counted across all communities, as before.

------------------------------------------------------------------------------
-- Structure
------------------------------------------------------------------------------

alter table public.communities
  add column description text check (length(description) <= 200),
  add column listed boolean not null default false;

create table public.community_members (
  community_id uuid not null references public.communities (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  role         text not null default 'pending' check (role in ('pending', 'member', 'admin', 'banned')),
  via          text not null default 'invite' check (via in ('invite', 'browse', 'created')),
  joined_at    timestamptz not null default now(),
  approved_at  timestamptz,
  primary key (community_id, user_id)
);
create index on public.community_members (user_id);
create index on public.community_members (community_id, role);

-- Everyone keeps the community and role they have today.
insert into public.community_members (community_id, user_id, role, via, joined_at, approved_at)
select community_id, id, role, 'invite', created_at,
       case when role in ('member', 'admin') then created_at end
from public.profiles;

alter table public.profiles alter column community_id drop not null;

alter table public.swaps add column community_id uuid references public.communities (id);
update public.swaps s set community_id = r.community_id from public.requests r where r.id = s.request_id;
create index on public.swaps (community_id, created_at);

create function public._swap_community() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.community_id := (select community_id from requests where id = new.request_id);
  return new;
end $$;
create trigger a_swap_community before insert on public.swaps
  for each row execute function public._swap_community();

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------

create function public.member_role(c uuid, u uuid default auth.uid()) returns text
language sql stable security definer set search_path = public as $$
  select role from community_members where community_id = c and user_id = u
$$;

-- May the signed-in person see this community's board and members?
create function public.can_see(c uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_members
                 where community_id = c and user_id = auth.uid()
                   and (role in ('member', 'admin') or (role = 'pending' and via = 'invite')))
$$;

create function public.approved_in(c uuid, u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_members
                 where community_id = c and user_id = u and role in ('member', 'admin'))
$$;

create function public.is_admin_of(c uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_members
                 where community_id = c and user_id = auth.uid() and role = 'admin')
$$;

-- Both approved in at least one community together.
create function public.shares_community(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_members x
                 join community_members y on y.community_id = x.community_id
                 where x.user_id = a and y.user_id = b
                   and x.role in ('member', 'admin') and y.role in ('member', 'admin'))
$$;

-- For row rules: does the signed-in person share an approved community with u?
create function public.i_share_with(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.shares_community(auth.uid(), u)
$$;

-- Older code paths that assumed one community: the person's only community, or null if
-- they are in several (then the per-community versions of the functions must be used).
create or replace function public.my_community() returns uuid
language sql stable security definer set search_path = public as $$
  select case when count(*) = 1 then (array_agg(community_id))[1] end
  from community_members where user_id = auth.uid() and role in ('pending', 'member', 'admin')
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.is_admin_of(public.my_community()), false)
$$;

create or replace function public.is_approved(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_members where user_id = u and role in ('member', 'admin'))
$$;

------------------------------------------------------------------------------
-- Trust: a vouch counts while both people are approved in a community together
------------------------------------------------------------------------------

create or replace function public.trust_tier(viewer uuid, other uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when viewer = other then 'circle'
    when exists (select 1 from vouches where voucher = viewer and vouchee = other)
         and shares_community(viewer, other) then 'circle'
    when exists (
      select 1 from vouches a join vouches b on b.voucher = a.vouchee
      where a.voucher = viewer and b.vouchee = other
        and shares_community(a.voucher, a.vouchee) and shares_community(b.voucher, b.vouchee)
    ) then 'fof'
    else 'new'
  end
$$;

create or replace function public.mutuals(viewer uuid, other uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.display_name order by p.display_name), '{}')
  from vouches a
  join vouches b on b.voucher = a.vouchee and b.vouchee = other
  join profiles p on p.id = a.vouchee
  where a.voucher = viewer
    and shares_community(a.voucher, a.vouchee) and shares_community(b.voucher, b.vouchee)
$$;

------------------------------------------------------------------------------
-- Who can see what
------------------------------------------------------------------------------

alter table public.community_members enable row level security;

create policy "see members of my communities" on public.community_members for select to authenticated
  using (user_id = auth.uid()
         or (role <> 'banned' and public.can_see(community_id))
         or public.is_admin_of(community_id));
grant select on public.community_members to authenticated;

drop policy "see own community" on public.communities;
create policy "see my communities" on public.communities for select to authenticated
  using (exists (select 1 from public.community_members m where m.community_id = id and m.user_id = auth.uid()));
-- The invite code is handed out by invite_code(), only to people who can see the community.
revoke select on public.communities from authenticated;
grant select (id, name, description, listed, created_at) on public.communities to authenticated;

drop policy "see self and members" on public.profiles;
drop policy "see unverified neighbours" on public.profiles;
create policy "see people I share a community or swap with" on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (select 1 from public.community_members m
               where m.user_id = profiles.id
                 and ((m.role <> 'banned' and public.can_see(m.community_id)) or public.is_admin_of(m.community_id)))
    or exists (select 1 from public.swaps s
               where (s.requester = auth.uid() and s.taker = profiles.id)
                  or (s.taker = auth.uid() and s.requester = profiles.id))
  );

drop policy "vouch for a member" on public.vouches;
create policy "vouch for someone in a shared community" on public.vouches for insert to authenticated
  with check (voucher = auth.uid() and public.i_share_with(vouchee));

drop policy "see requests" on public.requests;
create policy "see requests" on public.requests for select to authenticated
  using (
    user_id = auth.uid()
    or (public.can_see(community_id)
        and (visibility = 'all'
             or (exists (select 1 from public.vouches v where v.voucher = user_id and v.vouchee = auth.uid())
                 and public.i_share_with(user_id))))
  );
drop policy "post a request" on public.requests;
create policy "post a request" on public.requests for insert to authenticated
  with check (user_id = auth.uid() and public.approved_in(community_id) and filled = 0 and status = 'open');

drop policy "see own reports" on public.reports;
create policy "see own reports" on public.reports for select to authenticated
  using (reporter = auth.uid()
         or public.is_admin_of((select s.community_id from public.swaps s where s.id = swap_id)));

drop policy "admins and the nudger see nudges" on public.nudges;
create policy "admins and the nudger see nudges" on public.nudges for select to authenticated
  using (user_id = auth.uid() or public.is_admin_of(community_id));

------------------------------------------------------------------------------
-- Approval is per community
------------------------------------------------------------------------------

create or replace function public._require_approved() returns trigger
language plpgsql security definer set search_path = public as $$
declare who uuid[]; u uuid; c uuid;
begin
  if tg_table_name = 'requests' then who := array[new.user_id]; c := new.community_id;
  elsif tg_table_name = 'offers' then
    select user_id, community_id into u, c from requests where id = new.request_id;
    who := array[new.from_user, u];
  elsif tg_table_name = 'swaps' then
    who := array[new.requester, new.taker];
    c := (select community_id from requests where id = new.request_id);
  elsif tg_table_name = 'vouches' then
    if not is_approved(new.voucher) then
      raise exception 'Your account still needs admin approval before you can swap.';
    end if;
    if not shares_community(new.voucher, new.vouchee) then
      raise exception 'You can only mark people you share a community with.';
    end if;
    return new;
  elsif tg_table_name = 'swap_steps' then
    -- Ticking off a step. Background jobs (no signed-in user) are not people acting.
    if old.done_at is not null or new.done_at is null or auth.uid() is null then return new; end if;
    who := array[auth.uid()];
    c := (select community_id from swaps where id = new.swap_id);
  end if;
  foreach u in array who loop
    if not approved_in(c, u) then
      if u = auth.uid() then
        raise exception 'Your account still needs admin approval before you can swap.';
      end if;
      raise exception 'That person still needs admin approval before they can swap.';
    end if;
  end loop;
  return new;
end $$;

------------------------------------------------------------------------------
-- Joining, browsing and running a community
------------------------------------------------------------------------------

-- The person's profile, created on first join. Name and area stay as they are after that.
create function public._ensure_profile(p_display_name text, p_area text, p_community uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from profiles where id = auth.uid()) then return; end if;
  if coalesce(length(trim(p_display_name)), 0) < 2 then raise exception 'Add your name first'; end if;
  insert into profiles (id, community_id, display_name, area)
  values (auth.uid(), p_community, trim(p_display_name), nullif(trim(p_area), ''));
end $$;

create or replace function public.create_community(p_name text, p_display_name text, p_area text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if exists (select 1 from community_members m join communities x on x.id = m.community_id
             where m.user_id = auth.uid() and m.role = 'admin' and lower(trim(x.name)) = lower(trim(p_name))) then
    raise exception 'You already run a community called %', trim(p_name);
  end if;
  insert into communities (name) values (trim(p_name)) returning id into c;
  perform _ensure_profile(p_display_name, p_area, c);
  insert into community_members (community_id, user_id, role, via, approved_at)
  values (c, auth.uid(), 'admin', 'created', now());
  return c;
end $$;

-- Join with an invite link: in straight away as unverified.
create or replace function public.join_community(p_code text, p_display_name text, p_area text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid; m community_members;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select id into c from communities where invite_code = upper(trim(p_code));
  if c is null then raise exception 'That invite code does not match a community'; end if;
  perform _ensure_profile(p_display_name, p_area, c);
  select * into m from community_members where community_id = c and user_id = auth.uid();
  if m.role = 'banned' then raise exception 'An admin removed your access to this community'; end if;
  if m.user_id is null then
    insert into community_members (community_id, user_id, via) values (c, auth.uid(), 'invite');
  elsif m.role = 'pending' and m.via = 'browse' then
    -- Someone inside sent them the link: they may now look around like other invitees.
    update community_members set via = 'invite' where community_id = c and user_id = auth.uid();
  end if;
  return c;
end $$;

-- Listed communities, for the Browse screen. Never the invite code or who is in it.
create function public.browse_communities()
returns table (id uuid, name text, description text, members int, my_role text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.description,
         (select count(*)::int from community_members m where m.community_id = c.id and m.role in ('member', 'admin')),
         (select m.role from community_members m where m.community_id = c.id and m.user_id = auth.uid())
  from communities c
  where c.listed and auth.uid() is not null
  order by 4 desc, c.name
$$;

-- Ask to join a listed community from Browse: unverified, and sees nothing until approved.
create function public.join_listed(p_community uuid, p_display_name text default null, p_area text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare r text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from communities where id = p_community and listed) then
    raise exception 'That community is not open to join from Browse';
  end if;
  perform _ensure_profile(p_display_name, p_area, p_community);
  r := member_role(p_community);
  if r = 'banned' then raise exception 'An admin removed your access to this community'; end if;
  if r is null then
    insert into community_members (community_id, user_id, via) values (p_community, auth.uid(), 'browse');
  end if;
  return p_community;
end $$;

create function public.invite_code(p_community uuid) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_see(p_community) then raise exception 'Not available'; end if;
  return (select invite_code from communities where id = p_community);
end $$;

create function public.update_community(p_community uuid, p_name text, p_description text, p_listed boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin_of(p_community) then raise exception 'Only admins can do that'; end if;
  update communities set name = trim(p_name), description = nullif(trim(p_description), ''), listed = p_listed
  where id = p_community;
end $$;

create function public.set_member_role(p_community uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin_of(p_community) then raise exception 'Only admins can do that'; end if;
  if p_role not in ('pending', 'member', 'admin', 'banned') then raise exception 'Unknown role'; end if;
  if p_user = auth.uid() then raise exception 'You cannot change your own role'; end if;
  update community_members
     set role = p_role,
         approved_at = case when p_role in ('member', 'admin') then coalesce(approved_at, now()) else approved_at end
   where community_id = p_community and user_id = p_user;
  if not found then raise exception 'No such person in your community'; end if;
end $$;

create or replace function public.set_member_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if my_community() is null then raise exception 'Choose a community'; end if;
  perform set_member_role(my_community(), p_user, p_role);
end $$;

-- Unverified: ask this community's admins to have a look. Once a day per person per community.
create function public.nudge_admins(p_community uuid) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare m community_members; last timestamptz; hrs int;
begin
  -- Locking the row makes two quick taps count as one.
  select * into m from community_members where community_id = p_community and user_id = auth.uid() for update;
  if m.user_id is null then raise exception 'Join a community first'; end if;
  if m.role = 'banned' then raise exception 'An admin removed your access'; end if;
  if m.role <> 'pending' then raise exception 'You are already approved'; end if;
  select max(created_at) into last from nudges where user_id = m.user_id and community_id = p_community;
  if last > now() - interval '24 hours' then
    hrs := ceil(extract(epoch from (last + interval '24 hours' - now())) / 3600);
    raise exception 'You already nudged the admins today. You can nudge again in % hour%.',
      hrs, case when hrs = 1 then '' else 's' end;
  end if;
  insert into nudges (user_id, community_id) values (m.user_id, p_community);
  return now() + interval '24 hours';
end $$;

create or replace function public.nudge_admins() returns timestamptz
language plpgsql security definer set search_path = public as $$
begin
  if my_community() is null then
    if exists (select 1 from community_members where user_id = auth.uid() and role = 'banned') then
      raise exception 'An admin removed your access';
    end if;
    raise exception 'Choose a community';
  end if;
  return nudge_admins(my_community());
end $$;

------------------------------------------------------------------------------
-- The board and swaps, per community
------------------------------------------------------------------------------

create function public.list_requests(p_community uuid)
returns table (
  id uuid, user_id uuid, display_name text, want public.currency, amount numeric,
  remaining numeric, rate numeric, usd_methods public.pay_method[], ils_methods public.pay_method[],
  area text, note text,
  visibility text, created_at timestamptz, tier text, mutuals text[], completed int
)
language sql stable security invoker set search_path = public as $$
  select r.id, r.user_id, p.display_name, r.want, r.amount, r.amount - r.filled, r.rate,
         r.usd_methods, r.ils_methods, r.area, r.note, r.visibility, r.created_at,
         trust_tier(auth.uid(), r.user_id), mutuals(auth.uid(), r.user_id),
         completed_swaps(r.user_id)
  from requests r join profiles p on p.id = r.user_id
  where r.status = 'open' and r.community_id = p_community
  order by r.created_at desc
  limit 300
$$;

create function public.list_incoming_offers(p_community uuid)
returns table (
  id uuid, request_id uuid, from_user uuid, display_name text, amount numeric,
  usd_method public.pay_method, ils_method public.pay_method, message text, created_at timestamptz,
  want public.currency,
  rate numeric, remaining numeric, tier text, mutuals text[], completed int
)
language sql stable security invoker set search_path = public as $$
  select o.id, o.request_id, o.from_user, p.display_name, o.amount, o.usd_method, o.ils_method, o.message,
         o.created_at, r.want, r.rate, r.amount - r.filled,
         trust_tier(auth.uid(), o.from_user), mutuals(auth.uid(), o.from_user),
         completed_swaps(o.from_user)
  from offers o
  join requests r on r.id = o.request_id
  join profiles p on p.id = o.from_user
  where r.user_id = auth.uid() and o.status = 'pending' and r.status = 'open' and r.community_id = p_community
  order by o.created_at desc
$$;

create or replace function public.make_offer(p_request uuid, p_amount numeric,
                                             p_usd public.pay_method, p_ils public.pay_method,
                                             p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare r requests; o uuid;
begin
  select * into r from requests where id = p_request;
  if r.id is null or r.status <> 'open' or not can_see(r.community_id)
     or (r.visibility = 'circle' and not (
           exists (select 1 from vouches where voucher = r.user_id and vouchee = auth.uid())
           and shares_community(r.user_id, auth.uid()))) then
    raise exception 'This request is not available';
  end if;
  if r.user_id = auth.uid() then raise exception 'That is your own request'; end if;
  if p_amount <= 0 or p_amount > r.amount - r.filled then
    raise exception 'Only % is left on this request', r.amount - r.filled;
  end if;
  if not (p_usd = any (r.usd_methods)) then raise exception 'They did not list % for dollars', p_usd; end if;
  if not (p_ils = any (r.ils_methods)) then raise exception 'They did not list % for shekels', p_ils; end if;
  insert into offers (request_id, from_user, amount, usd_method, ils_method, message)
  values (p_request, auth.uid(), round(p_amount, 2), p_usd, p_ils, nullif(trim(p_message), ''))
  returning id into o;
  return o;
end $$;

create or replace function public.take_request(p_request uuid, p_usd public.pay_method, p_ils public.pay_method)
returns uuid language plpgsql security definer set search_path = public as $$
declare r requests;
begin
  select * into r from requests where id = p_request;
  if r.id is null or not can_see(r.community_id)
     or (r.visibility = 'circle' and not (
           exists (select 1 from vouches where voucher = r.user_id and vouchee = auth.uid())
           and shares_community(r.user_id, auth.uid()))) then
    raise exception 'This request is not available';
  end if;
  return _create_swap(p_request, auth.uid(), r.amount - r.filled, p_usd, p_ils, null);
end $$;

create or replace function public.accept_offer(p_offer uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare o offers; r requests; s uuid;
begin
  select * into o from offers where id = p_offer for update;
  select * into r from requests where id = o.request_id;
  if o.id is null or r.user_id <> auth.uid() then raise exception 'Not your offer to accept'; end if;
  if o.status <> 'pending' then raise exception 'This offer was already answered'; end if;
  if member_role(r.community_id, o.from_user) is distinct from 'member'
     and member_role(r.community_id, o.from_user) is distinct from 'admin' then
    if member_role(r.community_id, o.from_user) = 'pending' then
      raise exception 'That person still needs admin approval before they can swap.';
    end if;
    raise exception 'That person is no longer an active member';
  end if;
  s := _create_swap(o.request_id, o.from_user, least(o.amount, r.amount - r.filled),
                     o.usd_method, o.ils_method, o.id);
  update offers set status = 'accepted' where id = o.id;
  return s;
end $$;

create or replace function public.resolve_report(p_report uuid, p_outcome text)
returns void language plpgsql security definer set search_path = public as $$
declare rep reports; s swaps;
begin
  select * into rep from reports where id = p_report;
  select * into s from swaps where id = rep.swap_id;
  if s.id is null or not is_admin_of(s.community_id) then raise exception 'Only admins can do that'; end if;
  if p_outcome not in ('done', 'cancelled', 'active') then raise exception 'Unknown outcome'; end if;
  update reports set resolved_at = now() where id = p_report;
  update swaps set status = p_outcome,
         finished_at = case when p_outcome = 'active' then null else now() end
  where id = s.id;
end $$;

create function public.list_reports(p_community uuid)
returns table (
  id uuid, swap_id uuid, details text, created_at timestamptz, reporter_name text,
  requester_name text, taker_name text, want public.currency, requester_gets numeric,
  taker_gets numeric, usd_method public.pay_method, ils_method public.pay_method, swap_status text, steps_done int, steps_total int
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin_of(p_community) then raise exception 'Only admins can do that'; end if;
  return query
  select rp.id, rp.swap_id, rp.details, rp.created_at, pr.display_name, p1.display_name,
         p2.display_name, s.want, s.requester_gets, s.taker_gets, s.usd_method, s.ils_method, s.status,
         (select count(*)::int from swap_steps x where x.swap_id = s.id and x.done_at is not null),
         (select count(*)::int from swap_steps x where x.swap_id = s.id)
  from reports rp
  join swaps s on s.id = rp.swap_id
  join profiles pr on pr.id = rp.reporter
  join profiles p1 on p1.id = s.requester
  join profiles p2 on p2.id = s.taker
  where rp.resolved_at is null and s.community_id = p_community
  order by rp.created_at;
end $$;

create or replace function public.list_reports()
returns table (
  id uuid, swap_id uuid, details text, created_at timestamptz, reporter_name text,
  requester_name text, taker_name text, want public.currency, requester_gets numeric,
  taker_gets numeric, usd_method public.pay_method, ils_method public.pay_method, swap_status text, steps_done int, steps_total int
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can do that'; end if;
  return query select * from list_reports(my_community());
end $$;

-- What is waiting on me in each community: offers on my requests and swap steps that are my turn.
create function public.todo_counts()
returns table (community_id uuid, n int)
language sql stable security definer set search_path = public as $$
  select c, count(*)::int from (
    select r.community_id as c from offers o join requests r on r.id = o.request_id
    where r.user_id = auth.uid() and o.status = 'pending' and r.status = 'open'
    union all
    select s.community_id from swaps s
    where s.status = 'active' and auth.uid() in (s.requester, s.taker)
      and exists (
        select 1 from swap_steps x
        where x.swap_id = s.id and x.actor = auth.uid() and x.done_at is null
          and (x.kind = 'send' or exists (select 1 from swap_steps y where y.swap_id = s.id
                 and y.round = x.round and y.seq = x.seq - 1 and y.done_at is not null))
          and (s.rounds = 1 or not exists (select 1 from swap_steps y where y.swap_id = s.id and y.done_at is null
                 and (y.round < x.round or (y.round = x.round and y.seq < x.seq)))))
  ) t group by c
$$;

-- People you know: those who marked "I know them" for each other, and people approved in a
-- community where you are approved too. Names and shared communities only.
create function public.people_you_know()
returns table (user_id uuid, display_name text, i_know boolean, knows_me boolean, communities text[])
language sql stable security definer set search_path = public as $$
  with mine as (
    select community_id from community_members where user_id = auth.uid() and role in ('member', 'admin')
  ), linked as (
    select m.user_id from community_members m join mine using (community_id)
    where m.role in ('member', 'admin') and m.user_id <> auth.uid()
    union
    select a.vouchee from vouches a join vouches b on b.voucher = a.vouchee and b.vouchee = a.voucher
    where a.voucher = auth.uid()
  )
  select p.id, p.display_name,
         exists (select 1 from vouches v where v.voucher = auth.uid() and v.vouchee = p.id),
         exists (select 1 from vouches v where v.voucher = p.id and v.vouchee = auth.uid()),
         coalesce((select array_agg(c.name order by c.name) from community_members m
                   join mine using (community_id) join communities c on c.id = m.community_id
                   where m.user_id = p.id and m.role in ('member', 'admin')), '{}')
  from linked l join profiles p on p.id = l.user_id
  where auth.uid() is not null
  order by p.display_name
$$;

------------------------------------------------------------------------------
-- Emails: lists, preferences and who gets what, per community
------------------------------------------------------------------------------

alter table public.email_prefs
  add column surveys boolean not null default true,   -- the one-time "how is Zuz working for you?" survey
  add column weekly  boolean not null default true;   -- admins only: "This week in Zuz" on Sundays
grant update (surveys, weekly) on public.email_prefs to authenticated;

alter table public.email_outbox drop constraint email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check
  check (kind in ('new_member', 'nudge', 'money_sent', 'your_turn', 'daily', 'survey', 'weekly', 'person_report'));
alter table public.email_outbox drop constraint email_outbox_list_check;
alter table public.email_outbox add constraint email_outbox_list_check
  check (list in ('daily', 'swaps', 'admin', 'surveys', 'weekly'));

create or replace function public._can_email(u uuid, l text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles p
    join email_prefs e on e.user_id = p.id
    join auth.users au on au.id = p.id
    where p.id = u
      and coalesce(au.email, '') <> ''
      and case l
        when 'admin'   then e.admin and exists (select 1 from community_members m where m.user_id = u and m.role = 'admin')
        when 'weekly'  then e.weekly and exists (select 1 from community_members m where m.user_id = u and m.role = 'admin')
        when 'swaps'   then e.swaps and exists (select 1 from community_members m where m.user_id = u and m.role in ('member', 'admin'))
        when 'surveys' then e.surveys and exists (select 1 from community_members m where m.user_id = u and m.role in ('member', 'admin'))
        when 'daily'   then e.daily and exists (select 1 from community_members m where m.user_id = u and m.role in ('pending', 'member', 'admin'))
        else false end)
$$;

-- New members: tell that community's admins (also people who asked to join from Browse).
drop trigger email_new_member on public.profiles;
create or replace function public._email_new_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'pending' then
    perform _enqueue(a.user_id, 'new_member', 'admin', 'new_member:' || new.community_id || ':' || new.user_id || ':' || a.user_id,
      new.user_id,
      jsonb_build_object('member_name', p.display_name, 'member_area', p.area, 'community', c.name,
                         'via', new.via))
    from community_members a, profiles p, communities c
    where a.community_id = new.community_id and a.role = 'admin' and p.id = new.user_id and c.id = new.community_id;
  end if;
  return new;
end $$;
create trigger email_new_member after insert on public.community_members
  for each row execute function public._email_new_member();

create or replace function public._email_nudge() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform _enqueue(a.user_id, 'nudge', 'admin', 'nudge:' || new.id || ':' || a.user_id, new.user_id,
    jsonb_build_object('member_name', p.display_name, 'member_area', p.area, 'joined_at', m.joined_at, 'community', c.name))
  from community_members m, community_members a, profiles p, communities c
  where m.user_id = new.user_id and m.community_id = new.community_id and p.id = new.user_id
    and a.community_id = new.community_id and a.role = 'admin' and c.id = new.community_id;
  return new;
end $$;

-- The morning update: one email per person, with a section for each community they can see.
create or replace function public.enqueue_daily(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare
  local timestamp := p_now at time zone 'Asia/Jerusalem';
  u record; cm record; reqs jsonb; mems jsonb; nreq int; nmem int; n int := 0;
  sections jsonb; treq int; tmem int;
begin
  -- The job runs hourly; 8 to 10 gives it a few chances if one run is missed.
  if extract(hour from local) not between 8 and 10 then return 0; end if;
  for u in select p.id, p.area from profiles p
           where exists (select 1 from community_members m where m.user_id = p.id
                         and (m.role in ('member', 'admin') or (m.role = 'pending' and m.via = 'invite')))
  loop
    if not _can_email(u.id, 'daily') then continue; end if;
    if exists (select 1 from email_outbox o where o.dedupe_key = 'daily:' || u.id || ':' || to_char(local, 'YYYY-MM-DD')) then
      continue;
    end if;
    sections := '[]'; treq := 0; tmem := 0;
    for cm in
      select m.community_id, c.name from community_members m join communities c on c.id = m.community_id
      where m.user_id = u.id and (m.role in ('member', 'admin') or (m.role = 'pending' and m.via = 'invite'))
      order by c.name
    loop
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
        where r.community_id = cm.community_id and r.status = 'open' and r.amount > r.filled
          and r.user_id <> u.id and approved_in(cm.community_id, r.user_id)
          and r.created_at > p_now - interval '24 hours' and r.created_at <= p_now
          and (r.visibility = 'all'
               or (exists (select 1 from vouches v where v.voucher = r.user_id and v.vouchee = u.id)
                   and shares_community(r.user_id, u.id)))
      ) x;

      select count(*)::int, coalesce(jsonb_agg(j order by k) filter (where k <= 8), '[]'::jsonb)
      into nmem, mems
      from (
        select jsonb_build_object('name', p.display_name, 'area', p.area, 'unverified', m.role = 'pending') as j,
               row_number() over (order by m.joined_at desc) as k
        from community_members m join profiles p on p.id = m.user_id
        where m.community_id = cm.community_id and m.user_id <> u.id and m.role in ('pending', 'member', 'admin')
          and m.joined_at > p_now - interval '24 hours' and m.joined_at <= p_now
      ) x;

      if nreq > 0 or nmem > 0 then
        sections := sections || jsonb_build_array(jsonb_build_object('community', cm.name,
          'requests', reqs, 'more_requests', nreq - jsonb_array_length(reqs),
          'members', mems, 'more_members', nmem - jsonb_array_length(mems)));
        treq := treq + nreq; tmem := tmem + nmem;
      end if;
    end loop;

    if jsonb_array_length(sections) = 0 then continue; end if;
    if _enqueue(u.id, 'daily', 'daily', 'daily:' || u.id || ':' || to_char(local, 'YYYY-MM-DD'), null,
         jsonb_build_object('area', u.area, 'date', to_char(local, 'YYYY-MM-DD'),
           'community', sections->0->>'community', 'sections', sections,
           'total_requests', treq, 'total_members', tmem)) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Morning updates, weekly reports and person reports are not urgent; old ones are dropped.
create or replace function public.claim_emails(p_limit int default 25)
returns table (id uuid, kind text, list text, to_email text, to_name text, token uuid, payload jsonb, attempts int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  update email_outbox set status = 'failed', error = coalesce(error, 'gave up after 5 tries')
  where status = 'sending' and claimed_at < now() - interval '10 minutes' and attempts >= 5;
  update email_outbox set status = 'skipped', error = 'opted out, removed or no email address'
  where status = 'queued' and not _can_email(user_id, list);
  update email_outbox set status = 'skipped', error = 'too old to send'
  where status = 'queued' and kind in ('daily', 'weekly') and created_at < now() - interval '12 hours';

  return query
  with c as (
    select o.id from email_outbox o
    where o.status = 'queued' or (o.status = 'sending' and o.claimed_at < now() - interval '10 minutes')
    order by case o.kind when 'money_sent' then 0 when 'your_turn' then 1
                         when 'daily' then 3 when 'weekly' then 3 when 'survey' then 4 else 2 end, o.created_at
    limit p_limit
    for update skip locked
  )
  update email_outbox o set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
  from c, profiles p, email_prefs e, auth.users au
  where o.id = c.id and p.id = o.user_id and e.user_id = o.user_id and au.id = o.user_id
  returning o.id, o.kind, o.list, au.email::text, p.display_name, e.token, o.payload, o.attempts;
end $$;

create or replace function public.unsubscribe(p_token uuid, p_list text, p_on boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e email_prefs;
begin
  if p_list not in ('daily', 'swaps', 'admin', 'surveys', 'weekly', 'all') then raise exception 'Unknown email list'; end if;
  update email_prefs set
    daily   = case when p_list in ('daily', 'all')   then p_on else daily end,
    swaps   = case when p_list in ('swaps', 'all')   then p_on else swaps end,
    admin   = case when p_list in ('admin', 'all')   then p_on else admin end,
    surveys = case when p_list in ('surveys', 'all') then p_on else surveys end,
    weekly  = case when p_list in ('weekly', 'all')  then p_on else weekly end
  where token = p_token
  returning * into e;
  if e.user_id is null then raise exception 'This unsubscribe link is not valid anymore'; end if;
  return jsonb_build_object('list', p_list, 'on', p_on, 'daily', e.daily, 'swaps', e.swaps, 'admin', e.admin,
                            'surveys', e.surveys, 'weekly', e.weekly);
end $$;

------------------------------------------------------------------------------
-- Access
------------------------------------------------------------------------------

revoke execute on function public._swap_community(), public._ensure_profile(text, text, uuid),
  public.member_role(uuid, uuid), public.shares_community(uuid, uuid)
  from public, anon, authenticated;
revoke execute on function public.can_see(uuid), public.approved_in(uuid, uuid), public.is_admin_of(uuid),
  public.i_share_with(uuid), public.browse_communities(), public.join_listed(uuid, text, text), public.invite_code(uuid),
  public.update_community(uuid, text, text, boolean), public.set_member_role(uuid, uuid, text),
  public.nudge_admins(uuid), public.list_requests(uuid), public.list_incoming_offers(uuid),
  public.list_reports(uuid), public.todo_counts(), public.people_you_know()
  from public, anon;
grant execute on function public.can_see(uuid), public.approved_in(uuid, uuid), public.is_admin_of(uuid),
  public.i_share_with(uuid), public.browse_communities(), public.join_listed(uuid, text, text), public.invite_code(uuid),
  public.update_community(uuid, text, text, boolean), public.set_member_role(uuid, uuid, text),
  public.nudge_admins(uuid), public.list_requests(uuid), public.list_incoming_offers(uuid),
  public.list_reports(uuid), public.todo_counts(), public.people_you_know()
  to authenticated;
-- Functions this migration replaced keep the access 0001-0008 gave them.
revoke execute on function public.unsubscribe(uuid, text, boolean) from public;
grant execute on function public.unsubscribe(uuid, text, boolean) to anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.community_members;
  end if;
end $$;
