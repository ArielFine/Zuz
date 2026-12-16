-- Feedback. Who sees what:
--   * Reports about a person (didn't honour a swap, fake posts, scammer, doesn't belong, other):
--     that community's admins and the app owners. The reported person never sees it, and a
--     complaint about an admin goes to the app owners only.
--   * Everything else (something broke, ideas, how it looks, "how did it go?" after a swap,
--     the survey): the app owners only.
--   * Everyone sees what they sent themselves.
-- App owners are set by hand in the SQL editor (see README):
--   insert into app_owners (user_id) select id from auth.users where email = 'you@example.com';

create table public.app_owners (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.app_owners enable row level security;
create policy "see if I am an owner" on public.app_owners for select to authenticated
  using (user_id = auth.uid());
grant select on public.app_owners to authenticated;

create function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_owners where user_id = auth.uid())
$$;

create table public.feedback (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('broke', 'idea', 'looks', 'report', 'swap', 'survey')),
  user_id         uuid references public.profiles (id) on delete set null,  -- null: an anonymous survey
  community_id    uuid references public.communities (id) on delete set null,
  about_user      uuid references public.profiles (id) on delete set null,  -- reports: who it is about
  reason          text check (reason in ('no_show', 'fake', 'scam', 'not_member', 'admin', 'other')),
  swap_id         uuid references public.swaps (id) on delete cascade,
  rating          text check (rating in ('up', 'down')),                   -- "how did it go?"; null = dismissed
  answers         jsonb,                                                   -- the survey
  body            text check (length(body) <= 2000),
  screenshot_path text,
  created_at      timestamptz not null default now(),
  check (kind <> 'report' or (about_user is not null and reason is not null and community_id is not null)),
  check (kind <> 'swap' or swap_id is not null)
);
create unique index feedback_one_per_swap on public.feedback (user_id, swap_id) where kind = 'swap';
create index on public.feedback (created_at desc);
create index on public.feedback (community_id, created_at);

-- Who may read a feedback row (also used by the screenshot storage rules).
create function public.can_read_feedback(f public.feedback) returns boolean
language sql stable security definer set search_path = public as $$
  select f.user_id = auth.uid()
      or is_owner()
      or (f.kind = 'report' and f.reason <> 'admin' and f.about_user is distinct from auth.uid()
          and is_admin_of(f.community_id))
$$;

alter table public.feedback enable row level security;
create policy "owners, the sender, and admins for reports" on public.feedback for select to authenticated
  using (public.can_read_feedback(feedback));
grant select on public.feedback to authenticated;

-- Each person answers the survey once. Kept apart from the answers, so anonymous answers stay anonymous.
create table public.survey_done (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  at      timestamptz not null default now()
);
alter table public.survey_done enable row level security;

------------------------------------------------------------------------------
-- Sending feedback
------------------------------------------------------------------------------

create function public._feedback_limit() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if (select count(*) from feedback where user_id = auth.uid() and created_at > now() - interval '24 hours') >= 20 then
    raise exception 'That''s a lot of feedback for one day. Please try again tomorrow.';
  end if;
end $$;

create function public._check_screenshot(p text) returns text
language plpgsql stable as $$
begin
  if p is null then return null; end if;
  if p not like auth.uid()::text || '/%' then raise exception 'Bad screenshot path'; end if;
  return p;
end $$;

-- Something broke / an idea / how it looks. Goes to the app owners.
create function public.send_feedback(p_kind text, p_body text, p_screenshot text default null, p_community uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare f uuid;
begin
  perform _feedback_limit();
  if p_kind not in ('broke', 'idea', 'looks') then raise exception 'Choose what kind of feedback this is'; end if;
  if coalesce(length(trim(p_body)), 0) = 0 then raise exception 'Write a few words first'; end if;
  insert into feedback (kind, user_id, community_id, body, screenshot_path)
  values (p_kind, auth.uid(),
          case when member_role(p_community) in ('pending', 'member', 'admin') then p_community end,
          trim(p_body), _check_screenshot(p_screenshot))
  returning id into f;
  return f;
end $$;

-- Report a person in a community you are in. Goes to that community's admins (never the
-- person reported) and the app owners; a complaint about an admin goes to the owners only.
create function public.report_person(p_community uuid, p_user uuid, p_reason text, p_body text,
                                     p_screenshot text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare f uuid;
begin
  perform _feedback_limit();
  if member_role(p_community) is null or member_role(p_community) = 'banned' then
    raise exception 'You can only report people in a community you are in';
  end if;
  if p_user = auth.uid() then raise exception 'You cannot report yourself'; end if;
  if member_role(p_community, p_user) is null then raise exception 'That person is not in this community'; end if;
  if p_reason not in ('no_show', 'fake', 'scam', 'not_member', 'admin', 'other') then
    raise exception 'Choose what happened';
  end if;
  if (select count(*) from feedback where user_id = auth.uid() and kind = 'report'
        and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'You have sent a lot of reports today. Please try again tomorrow.';
  end if;
  insert into feedback (kind, user_id, community_id, about_user, reason, body, screenshot_path)
  values ('report', auth.uid(), p_community, p_user, p_reason, nullif(trim(p_body), ''), _check_screenshot(p_screenshot))
  returning id into f;

  -- Email the admins: names and the reason only, never what was written.
  if p_reason <> 'admin' then
    perform _enqueue(a.user_id, 'person_report', 'admin', 'person_report:' || f || ':' || a.user_id, f,
      jsonb_build_object('reporter_name', (select display_name from profiles where id = auth.uid()),
                         'about_name', (select display_name from profiles where id = p_user),
                         'reason', p_reason, 'community', (select name from communities where id = p_community)))
    from community_members a
    where a.community_id = p_community and a.role = 'admin' and a.user_id <> p_user and a.user_id <> auth.uid();
  end if;
  return f;
end $$;

-- "How did it go?" after a finished swap. p_rating null means dismissed. Once per person per swap.
create function public.rate_swap(p_swap uuid, p_rating text, p_comment text default null)
returns void language plpgsql security definer set search_path = public as $$
declare s swaps;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into s from swaps where id = p_swap;
  if s.id is null or auth.uid() not in (s.requester, s.taker) then raise exception 'Not your swap'; end if;
  if s.status <> 'done' then raise exception 'You can rate a swap once it is finished'; end if;
  if p_rating is not null and p_rating not in ('up', 'down') then raise exception 'Unknown rating'; end if;
  insert into feedback (kind, user_id, community_id, swap_id, rating, body)
  values ('swap', auth.uid(), s.community_id, p_swap, p_rating, nullif(trim(p_comment), ''))
  on conflict (user_id, swap_id) where kind = 'swap' do nothing;
end $$;

-- Finished swaps from the last 30 days that I haven't rated or dismissed yet.
create function public.swaps_to_rate()
returns table (swap_id uuid, community_id uuid, other_id uuid, other_name text, finished_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.community_id, o.id, o.display_name, s.finished_at
  from swaps s
  join profiles o on o.id = case when s.requester = auth.uid() then s.taker else s.requester end
  where s.status = 'done' and auth.uid() in (s.requester, s.taker)
    and s.finished_at > now() - interval '30 days'
    and not exists (select 1 from feedback f where f.kind = 'swap' and f.swap_id = s.id and f.user_id = auth.uid())
  order by s.finished_at desc
$$;

------------------------------------------------------------------------------
-- The survey: from the email link (no sign-in needed) or signed in. Anonymous if they choose.
------------------------------------------------------------------------------

create function public._survey_user(p_token uuid) returns uuid
language sql stable security definer set search_path = public as $$
  -- From an email link: whoever the link belongs to (or no one, if it's wrong). Otherwise: signed in.
  select case when p_token is not null then (select user_id from email_prefs where token = p_token) else auth.uid() end
$$;

create function public.survey_status(p_token uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u uuid := _survey_user(p_token);
begin
  if u is null then return jsonb_build_object('valid', false, 'answered', false); end if;
  return jsonb_build_object('valid', true, 'answered', exists (select 1 from survey_done where user_id = u));
end $$;

create function public.submit_survey(p_answers jsonb, p_token uuid default null, p_anonymous boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare u uuid := _survey_user(p_token); a jsonb := '{}'; k text;
begin
  if u is null then raise exception 'This survey link is not valid anymore'; end if;
  foreach k in array array['ease', 'trust', 'looks'] loop
    if p_answers ? k and jsonb_typeof(p_answers->k) = 'number' then
      if (p_answers->>k)::numeric not in (1, 2, 3, 4, 5) then raise exception 'Answers go from 1 to 5'; end if;
      a := a || jsonb_build_object(k, (p_answers->>k)::int);
    end if;
  end loop;
  if coalesce(p_answers->>'recommend', '') in ('yes', 'maybe', 'no') then
    a := a || jsonb_build_object('recommend', p_answers->>'recommend');
  end if;
  if length(trim(coalesce(p_answers->>'missing', ''))) > 0 then
    a := a || jsonb_build_object('missing', left(trim(p_answers->>'missing'), 1000));
  end if;
  if a = '{}' then raise exception 'Answer at least one question'; end if;
  insert into survey_done (user_id) values (u) on conflict do nothing;
  if not found then raise exception 'You already answered the survey. Thank you!'; end if;
  insert into feedback (kind, user_id, answers) values ('survey', case when p_anonymous then null else u end, a);
end $$;

-- Survey email: 3 days after a person's first finished swap, once ever.
create function public.enqueue_surveys(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare u record; n int := 0;
begin
  for u in
    select p.id, min(s.finished_at) as first_done
    from profiles p join swaps s on s.status = 'done' and p.id in (s.requester, s.taker)
    group by p.id
    having min(s.finished_at) <= p_now - interval '3 days'
  loop
    if exists (select 1 from survey_done d where d.user_id = u.id) then continue; end if;
    if _enqueue(u.id, 'survey', 'surveys', 'survey:' || u.id, null,
                jsonb_build_object('first_swap_at', u.first_done), p_now) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

------------------------------------------------------------------------------
-- Reading feedback (Admin tab)
------------------------------------------------------------------------------

create function public.list_feedback(p_kind text default null, p_community uuid default null)
returns table (id uuid, kind text, created_at timestamptz, from_name text, community text, about_name text,
               reason text, rating text, answers jsonb, body text, screenshot_path text)
language sql stable security definer set search_path = public as $$
  select f.id, f.kind, f.created_at, fp.display_name, c.name, ap.display_name, f.reason, f.rating, f.answers,
         f.body, f.screenshot_path
  from feedback f
  left join profiles fp on fp.id = f.user_id
  left join profiles ap on ap.id = f.about_user
  left join communities c on c.id = f.community_id
  where (is_owner()
         or (f.kind = 'report' and f.reason <> 'admin' and f.about_user is distinct from auth.uid()
             and is_admin_of(f.community_id)))
    and (p_kind is null or f.kind = p_kind)
    and (p_community is null or f.community_id = p_community)
    and not (f.kind = 'swap' and f.rating is null and f.body is null)   -- a dismissed "How did it go?" says nothing
  order by f.created_at desc
  limit 300
$$;

------------------------------------------------------------------------------
-- Access
------------------------------------------------------------------------------

revoke execute on function public._feedback_limit(), public._check_screenshot(text), public._survey_user(uuid),
  public.enqueue_surveys(timestamptz), public.can_read_feedback(public.feedback)
  from public, anon, authenticated;
grant execute on function public.can_read_feedback(public.feedback) to authenticated;
grant execute on function public.enqueue_surveys(timestamptz) to service_role;
revoke execute on function public.is_owner(), public.send_feedback(text, text, text, uuid),
  public.report_person(uuid, uuid, text, text, text), public.rate_swap(uuid, text, text), public.swaps_to_rate(),
  public.list_feedback(text, uuid), public.survey_status(uuid), public.submit_survey(jsonb, uuid, boolean)
  from public, anon;
grant execute on function public.is_owner(), public.send_feedback(text, text, text, uuid),
  public.report_person(uuid, uuid, text, text, text), public.rate_swap(uuid, text, text), public.swaps_to_rate(),
  public.list_feedback(text, uuid)
  to authenticated;
-- The survey page works from the email link without signing in.
grant execute on function public.survey_status(uuid), public.submit_survey(jsonb, uuid, boolean) to anon, authenticated;
