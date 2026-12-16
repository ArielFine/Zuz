-- Usage reports: weekly totals for the Admin tab and the Sunday "This week in Zuz" email.
-- Totals only: nothing here follows what any one person does. Weeks run Sunday to Saturday,
-- Israel time. A community's admins see its numbers; app owners can also see all communities.

-- One row per week, oldest first, ending with the week that contains p_now.
-- p_community null means every community (app owners only, via community_stats).
create function public._stats(p_community uuid, p_weeks int, p_now timestamptz)
returns table (
  week_start date, new_members int, approved int, requests int, requests_with_offer int,
  swaps_started int, swaps_finished int, swaps_cancelled int, swaps_reported int,
  median_hours numeric, usd_volume numeric, ils_volume numeric, repeat_swappers int,
  feedback int, thumbs_up int, thumbs_down int
)
language sql stable security definer set search_path = public as $$
  with cur as (
    select (p_now at time zone 'Asia/Jerusalem')::date
           - extract(dow from (p_now at time zone 'Asia/Jerusalem'))::int as sunday
  ), w as (
    select cur.sunday - 7 * i as ws,
           ((cur.sunday - 7 * i)::timestamp at time zone 'Asia/Jerusalem') as t0,
           ((cur.sunday - 7 * i + 7)::timestamp at time zone 'Asia/Jerusalem') as t1
    from cur, generate_series(0, greatest(p_weeks, 1) - 1) i
  ), s as (
    select * from swaps where p_community is null or community_id = p_community
  )
  select w.ws,
    (select count(*)::int from community_members m
      where (p_community is null or m.community_id = p_community) and m.joined_at >= w.t0 and m.joined_at < w.t1),
    (select count(*)::int from community_members m
      where (p_community is null or m.community_id = p_community) and m.approved_at >= w.t0 and m.approved_at < w.t1
        and m.via <> 'created'),
    (select count(*)::int from requests r
      where (p_community is null or r.community_id = p_community) and r.created_at >= w.t0 and r.created_at < w.t1),
    (select count(*)::int from requests r
      where (p_community is null or r.community_id = p_community) and r.created_at >= w.t0 and r.created_at < w.t1
        and (exists (select 1 from offers o where o.request_id = r.id) or exists (select 1 from swaps x where x.request_id = r.id))),
    (select count(*)::int from s where s.created_at >= w.t0 and s.created_at < w.t1),
    (select count(*)::int from s where s.status = 'done' and s.finished_at >= w.t0 and s.finished_at < w.t1),
    (select count(*)::int from s where s.status = 'cancelled' and s.finished_at >= w.t0 and s.finished_at < w.t1),
    (select count(distinct rp.swap_id)::int from reports rp join s on s.id = rp.swap_id
      where rp.created_at >= w.t0 and rp.created_at < w.t1),
    (select round((percentile_cont(0.5) within group (order by extract(epoch from s.finished_at - s.created_at)))::numeric / 3600, 1)
       from s where s.status = 'done' and s.finished_at >= w.t0 and s.finished_at < w.t1),
    (select coalesce(sum(case when s.want = 'USD' then s.requester_gets else s.taker_gets end), 0)
       from s where s.status = 'done' and s.finished_at >= w.t0 and s.finished_at < w.t1),
    (select coalesce(sum(case when s.want = 'ILS' then s.requester_gets else s.taker_gets end), 0)
       from s where s.status = 'done' and s.finished_at >= w.t0 and s.finished_at < w.t1),
    (select count(*)::int from (
       select u from (select requester as u from s where s.status = 'done' and s.finished_at < w.t1
                      union all
                      select taker from s where s.status = 'done' and s.finished_at < w.t1) q
       group by u having count(*) >= 2) z),
    (select count(*)::int from feedback f
      where (p_community is null or f.community_id = p_community) and f.created_at >= w.t0 and f.created_at < w.t1
        and not (f.kind = 'swap' and f.rating is null)),
    (select count(*)::int from feedback f
      where (p_community is null or f.community_id = p_community) and f.created_at >= w.t0 and f.created_at < w.t1
        and f.kind = 'swap' and f.rating = 'up'),
    (select count(*)::int from feedback f
      where (p_community is null or f.community_id = p_community) and f.created_at >= w.t0 and f.created_at < w.t1
        and f.kind = 'swap' and f.rating = 'down')
  from w
  order by w.ws
$$;

create function public.community_stats(p_community uuid default null, p_weeks int default 8)
returns table (
  week_start date, new_members int, approved int, requests int, requests_with_offer int,
  swaps_started int, swaps_finished int, swaps_cancelled int, swaps_reported int,
  median_hours numeric, usd_volume numeric, ils_volume numeric, repeat_swappers int,
  feedback int, thumbs_up int, thumbs_down int
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (is_owner() or (p_community is not null and is_admin_of(p_community))) then
    raise exception 'Only admins can do that';
  end if;
  return query select * from _stats(p_community, least(greatest(p_weeks, 1), 26), now());
end $$;

-- Sunday morning: "This week in Zuz" to each admin, for each community they run.
create function public.enqueue_weekly(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare
  local timestamp := p_now at time zone 'Asia/Jerusalem';
  a record; wk record; prev record; n int := 0;
begin
  -- The job runs hourly at :07; 9 to 11 gives it a few chances if one run is missed.
  if extract(dow from local) <> 0 or extract(hour from local) not between 9 and 11 then return 0; end if;
  for a in
    select m.user_id, m.community_id, c.name from community_members m join communities c on c.id = m.community_id
    where m.role = 'admin'
  loop
    if exists (select 1 from email_outbox o
               where o.dedupe_key = 'weekly:' || a.user_id || ':' || a.community_id || ':' || to_char(local, 'YYYY-MM-DD')) then
      continue;
    end if;
    -- Rows: two weeks ago, last week (just ended), this week (just started).
    select * into prev from _stats(a.community_id, 3, p_now) order by week_start limit 1;
    select * into wk from _stats(a.community_id, 3, p_now) order by week_start offset 1 limit 1;
    if _enqueue(a.user_id, 'weekly', 'weekly',
         'weekly:' || a.user_id || ':' || a.community_id || ':' || to_char(local, 'YYYY-MM-DD'), a.community_id,
         jsonb_build_object('community', a.name, 'week_start', wk.week_start, 'week_end', wk.week_start + 6,
           'week', to_jsonb(wk), 'prev', to_jsonb(prev)), p_now) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

create or replace function public.zuz_hourly() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform enqueue_daily(now());
  perform enqueue_reminders(now());
  perform enqueue_surveys(now());
  perform enqueue_weekly(now());
end $$;

-- 0008's email_health() for one community, now that people can be in several.
create function public.email_health(p_community uuid)
returns table (stuck int, oldest timestamptz, setup_missing boolean, failed int, last_error text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin_of(p_community) then raise exception 'Only admins can do that'; end if;
  return query
  with mine as (
    select o.* from email_outbox o
    where exists (select 1 from community_members m where m.user_id = o.user_id and m.community_id = p_community)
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

revoke execute on function public._stats(uuid, int, timestamptz), public.enqueue_weekly(timestamptz)
  from public, anon, authenticated;
grant execute on function public.enqueue_weekly(timestamptz) to service_role;
revoke execute on function public.community_stats(uuid, int), public.email_health(uuid) from public, anon;
grant execute on function public.community_stats(uuid, int), public.email_health(uuid) to authenticated;
