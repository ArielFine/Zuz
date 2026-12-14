-- Chalifin: schema, trust rules and row-level security.
-- Every rule that protects money (who may see what, swap order, caps) lives
-- here in the database, so a modified browser cannot skip it.

create type public.currency as enum ('USD', 'ILS');
create type public.pay_method as enum ('Zelle', 'Bit', 'Cash', 'Bank transfer', 'PayBox');

-- Dollars move by Zelle, US bank transfer or cash; shekels by Bit, PayBox,
-- Israeli bank transfer or cash. Every swap has one method for each side.
create function public.usd_ok(m public.pay_method) returns boolean language sql immutable as $$
  select m in ('Zelle', 'Bank transfer', 'Cash') $$;
create function public.ils_ok(m public.pay_method) returns boolean language sql immutable as $$
  select m in ('Bit', 'PayBox', 'Bank transfer', 'Cash') $$;
create function public.all_usd_ok(ms public.pay_method[]) returns boolean language sql immutable as $$
  select cardinality(ms) > 0 and bool_and(public.usd_ok(m)) from unnest(ms) m $$;
create function public.all_ils_ok(ms public.pay_method[]) returns boolean language sql immutable as $$
  select cardinality(ms) > 0 and bool_and(public.ils_ok(m)) from unnest(ms) m $$;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

create table public.communities (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 2 and 60),
  invite_code text not null unique default upper(substr(md5(random()::text), 1, 8)),
  created_at  timestamptz not null default now()
);

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  community_id uuid not null references public.communities (id),
  display_name text not null check (length(trim(display_name)) between 2 and 40),
  area         text check (length(area) <= 60),
  role         text not null default 'pending'
               check (role in ('pending', 'member', 'admin', 'banned')),
  created_at   timestamptz not null default now()
);

-- Where a person gets paid. Visible only to themselves and to the
-- other side of a swap they are in.
create table public.payment_methods (
  user_id uuid not null references public.profiles (id) on delete cascade,
  method  public.pay_method not null,
  handle  text not null check (length(trim(handle)) between 1 and 120),
  primary key (user_id, method)
);

-- "I know them". Directed on purpose: someone else vouching for you
-- does not put them in your circle, so a scammer cannot vouch their way in.
create table public.vouches (
  voucher    uuid not null references public.profiles (id) on delete cascade,
  vouchee    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (voucher, vouchee),
  check (voucher <> vouchee)
);

create table public.requests (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  community_id uuid not null references public.communities (id),
  want         public.currency not null,             -- what the poster wants to receive
  amount       numeric(12, 2) not null check (amount > 0 and amount <= 100000),
  filled       numeric(12, 2) not null default 0 check (filled >= 0),
  rate         numeric(8, 4) not null check (rate between 1 and 10),  -- shekels per dollar
  usd_methods  public.pay_method[] not null check (public.all_usd_ok(usd_methods)),
  ils_methods  public.pay_method[] not null check (public.all_ils_ok(ils_methods)),
  area         text check (length(area) <= 60),
  note         text check (length(note) <= 280),
  visibility   text not null default 'all' check (visibility in ('circle', 'all')),
  status       text not null default 'open' check (status in ('open', 'filled', 'closed')),
  created_at   timestamptz not null default now(),
  check (filled <= amount)
);
create index on public.requests (community_id, status, created_at desc);

create table public.offers (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.requests (id) on delete cascade,
  from_user  uuid not null references public.profiles (id) on delete cascade,
  amount     numeric(12, 2) not null check (amount > 0),   -- in the request's `want` currency
  usd_method public.pay_method not null check (public.usd_ok(usd_method)),
  ils_method public.pay_method not null check (public.ils_ok(ils_method)),
  message    text check (length(message) <= 280),
  status     text not null default 'pending'
             check (status in ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at timestamptz not null default now()
);
create index on public.offers (request_id);
create index on public.offers (from_user);

create table public.swaps (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null references public.requests (id),
  offer_id       uuid references public.offers (id),
  requester      uuid not null references public.profiles (id),
  taker          uuid not null references public.profiles (id),
  want           public.currency not null,          -- what the requester receives
  requester_gets numeric(12, 2) not null,           -- in `want`
  taker_gets     numeric(12, 2) not null,           -- in the other currency
  rate           numeric(8, 4) not null,
  usd_method     public.pay_method not null,
  ils_method     public.pay_method not null,
  tier           text not null check (tier in ('circle', 'fof', 'new')),
  rounds         int not null check (rounds between 1 and 3),
  first_sender   uuid not null references public.profiles (id),
  status         text not null default 'active'
                 check (status in ('active', 'done', 'disputed', 'cancelled')),
  created_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index on public.swaps (requester);
create index on public.swaps (taker);

-- Each round has 4 steps: first sender sends, other side confirms,
-- other side sends, first sender confirms.
create table public.swap_steps (
  swap_id      uuid not null references public.swaps (id) on delete cascade,
  round        int not null,
  seq          int not null check (seq between 1 and 4),
  kind         text not null check (kind in ('send', 'confirm')),
  actor        uuid not null references public.profiles (id),
  amount       numeric(12, 2) not null,
  currency     public.currency not null,
  receipt_path text,
  done_at      timestamptz,
  primary key (swap_id, round, seq)
);

create table public.reports (
  id          uuid primary key default gen_random_uuid(),
  swap_id     uuid not null references public.swaps (id),
  reporter    uuid not null references public.profiles (id),
  details     text not null check (length(details) between 1 and 2000),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);

------------------------------------------------------------------------------
-- Helpers (security definer so policies can use them without recursion)
------------------------------------------------------------------------------

create function public.my_community() returns uuid
language sql stable security definer set search_path = public as $$
  select community_id from profiles
  where id = auth.uid() and role in ('member', 'admin')
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

create function public.completed_swaps(u uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from swaps
  where status = 'done' and (requester = u or taker = u)
$$;

-- How much `viewer` trusts `other`: circle (viewer vouched for them),
-- fof (someone viewer vouched for vouched for them) or new.
create function public.trust_tier(viewer uuid, other uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when viewer = other then 'circle'
    when exists (select 1 from vouches where voucher = viewer and vouchee = other) then 'circle'
    when exists (
      select 1 from vouches a join vouches b on b.voucher = a.vouchee
      where a.voucher = viewer and b.vouchee = other
    ) then 'fof'
    else 'new'
  end
$$;

-- Names of the people in viewer's circle who vouched for `other`.
create function public.mutuals(viewer uuid, other uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.display_name order by p.display_name), '{}')
  from vouches a
  join vouches b on b.voucher = a.vouchee and b.vouchee = other
  join profiles p on p.id = a.vouchee
  where a.voucher = viewer
$$;

create function public.tier_rank(t text) returns int
language sql immutable as $$
  select case t when 'circle' then 2 when 'fof' then 1 else 0 end
$$;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

alter table public.communities     enable row level security;
alter table public.profiles        enable row level security;
alter table public.payment_methods enable row level security;
alter table public.vouches         enable row level security;
alter table public.requests        enable row level security;
alter table public.offers          enable row level security;
alter table public.swaps           enable row level security;
alter table public.swap_steps      enable row level security;
alter table public.reports         enable row level security;

create policy "see own community" on public.communities for select to authenticated
  using (id in (select community_id from public.profiles where id = auth.uid()));

create policy "see self and members" on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or (community_id = public.my_community() and role in ('member', 'admin'))
    or (community_id = public.my_community() and public.is_admin())
  );
create policy "edit own profile" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy "own methods" on public.payment_methods for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "counterparty sees methods" on public.payment_methods for select to authenticated
  using (exists (
    select 1 from public.swaps s
    where s.status in ('active', 'disputed')
      and ((s.requester = auth.uid() and s.taker = user_id)
        or (s.taker = auth.uid() and s.requester = user_id))
  ));

create policy "see own vouches" on public.vouches for select to authenticated
  using (voucher = auth.uid() or vouchee = auth.uid());
create policy "vouch for a member" on public.vouches for insert to authenticated
  with check (
    voucher = auth.uid()
    and exists (select 1 from public.profiles p
                where p.id = vouchee and p.community_id = public.my_community()
                  and p.role in ('member', 'admin'))
  );
create policy "remove own vouch" on public.vouches for delete to authenticated
  using (voucher = auth.uid());

create policy "see requests" on public.requests for select to authenticated
  using (
    community_id = public.my_community()
    and (user_id = auth.uid()
         or visibility = 'all'
         or exists (select 1 from public.vouches v where v.voucher = user_id and v.vouchee = auth.uid()))
  );
create policy "post a request" on public.requests for insert to authenticated
  with check (
    user_id = auth.uid() and community_id = public.my_community()
    and filled = 0 and status = 'open'
  );

create policy "see offers I made or got" on public.offers for select to authenticated
  using (
    from_user = auth.uid()
    or exists (select 1 from public.requests r where r.id = request_id and r.user_id = auth.uid())
  );

create policy "see my swaps" on public.swaps for select to authenticated
  using (requester = auth.uid() or taker = auth.uid());

create policy "see my swap steps" on public.swap_steps for select to authenticated
  using (exists (select 1 from public.swaps s where s.id = swap_id
                 and (s.requester = auth.uid() or s.taker = auth.uid())));

create policy "see own reports" on public.reports for select to authenticated
  using (reporter = auth.uid()
         or (public.is_admin() and exists (
               select 1 from public.swaps s join public.profiles p on p.id = s.requester
               where s.id = swap_id and p.community_id = public.my_community())));

-- Only the name and area of a profile may be edited directly.
revoke insert, update, delete on public.profiles from anon, authenticated;
grant update (display_name, area) on public.profiles to authenticated;
-- Everything else that changes money state goes through the functions below.
revoke insert, update, delete on public.requests, public.offers, public.swaps,
  public.swap_steps, public.reports, public.communities from anon, authenticated;
grant insert on public.requests to authenticated;
revoke all on all tables in schema public from anon;

------------------------------------------------------------------------------
-- Joining
------------------------------------------------------------------------------

-- First-time setup: creates a community and makes the caller its admin.
create function public.create_community(p_name text, p_display_name text, p_area text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if exists (select 1 from profiles where id = auth.uid()) then
    raise exception 'You already belong to a community';
  end if;
  insert into communities (name) values (p_name) returning id into c;
  insert into profiles (id, community_id, display_name, area, role)
  values (auth.uid(), c, trim(p_display_name), nullif(trim(p_area), ''), 'admin');
  return c;
end $$;

-- Join with an invite code. Starts as pending until an admin approves.
create function public.join_community(p_code text, p_display_name text, p_area text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select id into c from communities where invite_code = upper(trim(p_code));
  if c is null then raise exception 'That invite code does not match a community'; end if;
  insert into profiles (id, community_id, display_name, area)
  values (auth.uid(), c, trim(p_display_name), nullif(trim(p_area), ''))
  on conflict (id) do nothing;
  return c;
end $$;

create function public.set_member_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can do that'; end if;
  if p_role not in ('pending', 'member', 'admin', 'banned') then raise exception 'Unknown role'; end if;
  if p_user = auth.uid() then raise exception 'You cannot change your own role'; end if;
  update profiles set role = p_role
  where id = p_user and community_id = my_community();
  if not found then raise exception 'No such person in your community'; end if;
end $$;

------------------------------------------------------------------------------
-- The board
------------------------------------------------------------------------------

create function public.list_requests()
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
  where r.status = 'open'
  order by r.created_at desc
  limit 300
$$;

create function public.list_incoming_offers()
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
  where r.user_id = auth.uid() and o.status = 'pending' and r.status = 'open'
  order by o.created_at desc
$$;

create function public.close_request(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update requests set status = 'closed' where id = p_id and user_id = auth.uid();
  if not found then raise exception 'Not your request'; end if;
  update offers set status = 'declined' where request_id = p_id and status = 'pending';
end $$;

------------------------------------------------------------------------------
-- Swaps
------------------------------------------------------------------------------

-- Internal: reserve part of a request and lay out the swap's steps.
create function public._create_swap(p_request uuid, p_taker uuid, p_amount numeric,
                                    p_usd public.pay_method, p_ils public.pay_method, p_offer uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  r requests; t1 text; t2 text; tier text; n int; first uuid; second uuid;
  usd numeric; other_amt numeric; s uuid; i int;
  f_total numeric; s_total numeric; f_cur currency; s_cur currency;
  f_done numeric := 0; s_done numeric := 0; f_part numeric; s_part numeric;
  score_req int; score_tak int;
begin
  select * into r from requests where id = p_request for update;
  if r.id is null or r.status <> 'open' then raise exception 'This request is no longer open'; end if;
  if r.user_id = p_taker then raise exception 'You cannot swap with yourself'; end if;
  if not (p_usd = any (r.usd_methods)) then raise exception 'They did not list % for dollars', p_usd; end if;
  if not (p_ils = any (r.ils_methods)) then raise exception 'They did not list % for shekels', p_ils; end if;
  p_amount := round(p_amount, 2);
  if p_amount <= 0 or p_amount > r.amount - r.filled then
    raise exception 'Only % is left on this request', r.amount - r.filled;
  end if;

  other_amt := round(case when r.want = 'USD' then p_amount * r.rate else p_amount / r.rate end, 2);
  usd := case when r.want = 'USD' then p_amount else other_amt end;

  -- Use whichever side trusts the other less.
  t1 := trust_tier(r.user_id, p_taker);
  t2 := trust_tier(p_taker, r.user_id);
  tier := case when tier_rank(t1) <= tier_rank(t2) then t1 else t2 end;

  if tier = 'new' and usd > 250
     and least(completed_swaps(r.user_id), completed_swaps(p_taker)) < 3 then
    raise exception 'Swaps with someone outside your circle are capped at $250 until both of you have 3 completed swaps';
  end if;

  -- All cash means one face-to-face handover, so there is nothing to stage.
  n := case when p_usd = 'Cash' and p_ils = 'Cash' then 1 else 3 - tier_rank(tier) end;

  -- The side the other trusts less, then the side with fewer completed swaps,
  -- sends first. On a tie the person taking the request goes first.
  score_req := tier_rank(t2) * 1000 + completed_swaps(r.user_id);
  score_tak := tier_rank(t1) * 1000 + completed_swaps(p_taker);
  if score_req < score_tak then first := r.user_id; second := p_taker;
  else first := p_taker; second := r.user_id; end if;

  insert into swaps (request_id, offer_id, requester, taker, want, requester_gets, taker_gets,
                     rate, usd_method, ils_method, tier, rounds, first_sender)
  values (r.id, p_offer, r.user_id, p_taker, r.want, p_amount, other_amt,
          r.rate, p_usd, p_ils, tier, n, first)
  returning id into s;

  -- The taker pays in the request's `want` currency; the requester pays the other.
  if first = p_taker then
    f_total := p_amount; f_cur := r.want; s_total := other_amt;
    s_cur := case when r.want = 'USD' then 'ILS'::currency else 'USD'::currency end;
  else
    f_total := other_amt; s_total := p_amount; s_cur := r.want;
    f_cur := case when r.want = 'USD' then 'ILS'::currency else 'USD'::currency end;
  end if;

  for i in 1..n loop
    f_part := case when i = n then f_total - f_done else round(f_total / n, 2) end;
    s_part := case when i = n then s_total - s_done else round(s_total / n, 2) end;
    f_done := f_done + f_part; s_done := s_done + s_part;
    insert into swap_steps (swap_id, round, seq, kind, actor, amount, currency) values
      (s, i, 1, 'send',    first,  f_part, f_cur),
      (s, i, 2, 'confirm', second, f_part, f_cur),
      (s, i, 3, 'send',    second, s_part, s_cur),
      (s, i, 4, 'confirm', first,  s_part, s_cur);
  end loop;

  update requests set filled = filled + p_amount,
         status = case when filled + p_amount >= amount then 'filled' else 'open' end
  where id = r.id;
  return s;
end $$;

-- Ask the requester to swap part (or all) of their request.
create function public.make_offer(p_request uuid, p_amount numeric,
                                  p_usd public.pay_method, p_ils public.pay_method,
                                  p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare r requests; o uuid;
begin
  select * into r from requests where id = p_request;
  if r.id is null or r.status <> 'open' or r.community_id is distinct from my_community()
     or (r.visibility = 'circle' and not exists (
           select 1 from vouches where voucher = r.user_id and vouchee = auth.uid())) then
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

-- Take everything left on a request and start the swap at once.
create function public.take_request(p_request uuid, p_usd public.pay_method, p_ils public.pay_method)
returns uuid language plpgsql security definer set search_path = public as $$
declare r requests;
begin
  select * into r from requests where id = p_request;
  if r.id is null or r.community_id is distinct from my_community()
     or (r.visibility = 'circle' and not exists (
           select 1 from vouches where voucher = r.user_id and vouchee = auth.uid())) then
    raise exception 'This request is not available';
  end if;
  return _create_swap(p_request, auth.uid(), r.amount - r.filled, p_usd, p_ils, null);
end $$;

create function public.accept_offer(p_offer uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare o offers; r requests; s uuid;
begin
  select * into o from offers where id = p_offer for update;
  select * into r from requests where id = o.request_id;
  if o.id is null or r.user_id <> auth.uid() then raise exception 'Not your offer to accept'; end if;
  if o.status <> 'pending' then raise exception 'This offer was already answered'; end if;
  if (select role from profiles where id = o.from_user) not in ('member', 'admin') then
    raise exception 'That person is no longer an active member';
  end if;
  s := _create_swap(o.request_id, o.from_user, least(o.amount, r.amount - r.filled),
                     o.usd_method, o.ils_method, o.id);
  update offers set status = 'accepted' where id = o.id;
  return s;
end $$;

create function public.answer_offer(p_offer uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_status = 'declined' then
    update offers o set status = 'declined' from requests r
    where o.id = p_offer and r.id = o.request_id and r.user_id = auth.uid() and o.status = 'pending';
  elsif p_status = 'withdrawn' then
    update offers set status = 'withdrawn'
    where id = p_offer and from_user = auth.uid() and status = 'pending';
  else
    raise exception 'Unknown answer';
  end if;
  if not found then raise exception 'You cannot change this offer'; end if;
end $$;

-- Tick off a step. Order is enforced when a swap has more than one round.
create function public.complete_step(p_swap uuid, p_round int, p_seq int, p_receipt text default null)
returns text language plpgsql security definer set search_path = public as $$
declare s swaps; st swap_steps;
begin
  select * into s from swaps where id = p_swap for update;
  if s.id is null or auth.uid() not in (s.requester, s.taker) then raise exception 'Not your swap'; end if;
  if s.status <> 'active' then raise exception 'This swap is %', s.status; end if;

  select * into st from swap_steps where swap_id = p_swap and round = p_round and seq = p_seq for update;
  if st.swap_id is null then raise exception 'No such step'; end if;
  if st.actor <> auth.uid() then raise exception 'This step is for the other person'; end if;
  if st.done_at is not null then raise exception 'Already done'; end if;

  if st.kind = 'confirm' and exists (
       select 1 from swap_steps where swap_id = p_swap and round = p_round
       and seq = p_seq - 1 and done_at is null) then
    raise exception 'They have not marked this as sent yet';
  end if;

  if s.rounds > 1 and exists (
       select 1 from swap_steps where swap_id = p_swap and done_at is null
       and (round < p_round or (round = p_round and seq < p_seq))) then
    raise exception 'Wait for the earlier steps first';
  end if;

  if st.kind = 'send' and s.tier <> 'circle' and p_receipt is null
     and (case when st.currency = 'USD' then s.usd_method else s.ils_method end) <> 'Cash' then
    raise exception 'Add a receipt screenshot when you mark a payment as sent';
  end if;
  if p_receipt is not null and p_receipt not like p_swap::text || '/%' then
    raise exception 'Bad receipt path';
  end if;

  update swap_steps set done_at = now(), receipt_path = case when st.kind = 'send' then p_receipt end
  where swap_id = p_swap and round = p_round and seq = p_seq;

  if not exists (select 1 from swap_steps where swap_id = p_swap and done_at is null) then
    update swaps set status = 'done', finished_at = now() where id = p_swap;
    return 'done';
  end if;
  return 'active';
end $$;

-- Either side can back out before any money has been marked as sent.
create function public.cancel_swap(p_swap uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s swaps;
begin
  select * into s from swaps where id = p_swap for update;
  if s.id is null or auth.uid() not in (s.requester, s.taker) then raise exception 'Not your swap'; end if;
  if s.status <> 'active' then raise exception 'This swap is %', s.status; end if;
  if exists (select 1 from swap_steps where swap_id = p_swap and kind = 'send' and done_at is not null) then
    raise exception 'Money has already been sent. Finish the swap or report a problem.';
  end if;
  update swaps set status = 'cancelled', finished_at = now() where id = p_swap;
  update requests set filled = filled - s.requester_gets,
         status = case when status = 'filled' then 'open' else status end
  where id = s.request_id;
  if s.offer_id is not null then update offers set status = 'withdrawn' where id = s.offer_id; end if;
end $$;

-- Freezes the swap and alerts the community admins.
create function public.report_swap(p_swap uuid, p_details text)
returns void language plpgsql security definer set search_path = public as $$
declare s swaps;
begin
  select * into s from swaps where id = p_swap for update;
  if s.id is null or auth.uid() not in (s.requester, s.taker) then raise exception 'Not your swap'; end if;
  insert into reports (swap_id, reporter, details) values (p_swap, auth.uid(), p_details);
  update swaps set status = 'disputed' where id = p_swap and status = 'active';
end $$;

-- Admin: settle a disputed swap as done or cancelled.
create function public.resolve_report(p_report uuid, p_outcome text)
returns void language plpgsql security definer set search_path = public as $$
declare rep reports; s swaps;
begin
  if not is_admin() then raise exception 'Only admins can do that'; end if;
  select * into rep from reports where id = p_report;
  select * into s from swaps where id = rep.swap_id;
  if (select community_id from profiles where id = s.requester) is distinct from my_community() then
    raise exception 'Not in your community';
  end if;
  if p_outcome not in ('done', 'cancelled', 'active') then raise exception 'Unknown outcome'; end if;
  update reports set resolved_at = now() where id = p_report;
  update swaps set status = p_outcome,
         finished_at = case when p_outcome = 'active' then null else now() end
  where id = s.id;
end $$;

-- Admin: open reports with enough of the swap to judge them.
create function public.list_reports()
returns table (
  id uuid, swap_id uuid, details text, created_at timestamptz, reporter_name text,
  requester_name text, taker_name text, want public.currency, requester_gets numeric,
  taker_gets numeric, usd_method public.pay_method, ils_method public.pay_method, swap_status text, steps_done int, steps_total int
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can do that'; end if;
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
  where rp.resolved_at is null and p1.community_id = my_community()
  order by rp.created_at;
end $$;

-- Lock down function access: internal helpers are not callable from the app.
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._create_swap(uuid, uuid, numeric, public.pay_method, public.pay_method, uuid) from authenticated;

-- Live updates in the app.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.requests, public.offers,
      public.swaps, public.swap_steps;
  end if;
end $$;
