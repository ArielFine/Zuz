-- Multiple communities, feedback, surveys and usage reports. Runs after scenario.sql
-- (same database, same people), via scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on

\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
\set D '''00000000-0000-0000-0000-00000000000d'''
\set E '''00000000-0000-0000-0000-00000000000e'''
\set F '''00000000-0000-0000-0000-00000000000f'''
\set G '''00000000-0000-0000-0000-000000000010'''
\set H '''00000000-0000-0000-0000-000000000011'''

reset role;
insert into auth.users (id, email) values
  (:F, 'user-f@example.test'),   -- Freida, starts a second community
  (:G, 'user-g@example.test'),   -- Gil, finds it in Browse
  (:H, 'user-h@example.test');   -- the app owner, in no community
insert into app_owners (user_id) values (:H);
delete from email_outbox;
select id as c1 from communities where name = 'Jerusalem swaps' \gset
-- Known starting point: B and C members of c1, D banned, E unverified.
update community_members set role = 'member' where user_id in (:B, :C);

set role authenticated;

------------------------------------------------------------------------------
-- A second community, and Browse
------------------------------------------------------------------------------

select t.as_user(:F);
select create_community('Old City', 'Freida', 'Old City') as c2 \gset
select t.expect_error($$select create_community('old city ', 'Freida')$$, 'already run a community called');
select t.ok((select role || via from community_members where user_id = :F) = 'admincreated', 'creator is admin of the new community');

select t.as_user(:G);
select t.ok((select count(*) from browse_communities()) = 0, 'unlisted communities don''t show in Browse');
select t.expect_error(format($$select join_listed(%L, 'Gil')$$, :'c2'), 'not open to join from Browse');

select t.as_user(:A);
select t.expect_error(format($$select update_community(%L, 'Old City', 'x', true)$$, :'c2'), 'Only admins');
select t.as_user(:F);
select update_community(:'c2', 'Old City', 'Shekels and dollars around the Old City', true);
select t.as_user(:G);
select t.ok((select string_agg(name || ':' || members || ':' || coalesce(my_role, '-'), ',') from browse_communities())
            = 'Old City:1:-', 'listed community shows in Browse, with its approved-member count');
select t.ok((select count(*) from browse_communities() where name = 'Jerusalem swaps') = 0, 'unlisted one still hidden');

-- F posts on the Old City board before Gil asks to join.
select t.as_user(:F);
insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods)
  values (:F, :'c2', 'USD', 80, 3.6, '{Zelle}', '{Bit}');

select t.as_user(:G);
select join_listed(:'c2', 'Gil', 'Baka');
select t.ok((select role || via from community_members where user_id = :G) = 'pendingbrowse', 'Browse join: unverified');
select t.ok((select count(*) from requests) = 0, 'Browse joiner sees no requests until approved');
select t.ok((select count(*) from community_members where user_id <> :G) = 0, 'Browse joiner sees no members until approved');
select t.ok((select count(*) from profiles) = 1, 'Browse joiner sees no one else''s profile');
select t.ok((select count(*) from list_requests(:'c2')) = 0, 'board empty for them too');
select t.expect_error(format($$select invite_code(%L)$$, :'c2'), 'Not available');
select t.expect_error(format($$select make_offer((select id from requests limit 1), 10, 'Zelle', 'Bit')$$), 'not available|null value|No such');

reset role;
select t.ok((select count(*) from email_outbox where kind = 'new_member' and user_id = :F) = 1
            and (select count(*) from email_outbox where kind = 'new_member' and user_id = :A) = 0,
  'Browse join: that community''s admin is told, nobody else');
set role authenticated;

------------------------------------------------------------------------------
-- Members lists stay inside their community
------------------------------------------------------------------------------

select t.as_user(:B);
select t.ok((select count(*) from community_members where community_id = :'c2') = 0,
  'a member can''t see the members of a community they''re not in');
select t.ok((select count(*) from profiles where id in (:F, :G)) = 0, 'or their profiles');
select t.ok((select count(*) from communities where id = :'c2') = 0, 'or the community itself');
select t.as_user(:F);
select t.ok((select count(*) from community_members where community_id = :'c1') = 0, 'works the other way too');

------------------------------------------------------------------------------
-- Approval is per community
------------------------------------------------------------------------------

select t.as_user(:F);
select invite_code(:'c2') as code2 \gset
select t.as_user(:B);
select join_community(:'code2', 'ignored', null);
select t.ok((select display_name from profiles where id = :B) = 'Dina', 'joining another community keeps your name');
select t.ok((select string_agg(role, ',' order by role) from community_members where user_id = :B) = 'member,pending',
  'B: member in one community, unverified in the other');
select t.expect_error(format($$insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods)
  values (%L, %L, 'USD', 50, 3.6, '{Zelle}', '{Bit}')$$, :B, :'c2'), 'needs admin approval');
select t.expect_error(format($$select take_request((select id from requests where community_id = %L limit 1), 'Zelle', 'Bit')$$, :'c2'),
  'needs admin approval');
insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods)
  values (:B, :'c1', 'USD', 20, 3.6, '{Zelle}', '{Bit}');
select t.ok(true, 'approval in one community doesn''t carry to another (still swaps where approved)');
select nudge_admins(:'c2');
select t.expect_error($$select nudge_admins()$$, 'Choose a community');

select t.as_user(:A);
select t.expect_error(format($$select set_member_role(%L, %L, 'member')$$, :'c2', :B), 'Only admins');
select t.as_user(:F);
select set_member_role(:'c2', :B, 'member');
select t.ok((select approved_at is not null from community_members where user_id = :B and community_id = :'c2'), 'approval time kept');
select t.as_user(:B);
insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods)
  values (:B, :'c2', 'USD', 50, 3.6, '{Zelle}', '{Bit}') returning id as rb2 \gset
select t.ok((select count(*) from list_requests(:'c2')) = 2 and (select count(*) from list_requests(:'c1') where id = :'rb2') = 0,
  'boards are per community');

------------------------------------------------------------------------------
-- Trust (option a): "I know them" counts in every community you share
------------------------------------------------------------------------------

select t.as_user(:B);
insert into vouches (voucher, vouchee) select :B, :A where not exists (select 1 from vouches where voucher = :B and vouchee = :A);
select t.as_user(:A);
select join_community(:'code2', 'x', null);
select t.as_user(:F); select set_member_role(:'c2', :A, 'member');
select t.as_user(:A);
select take_request(:'rb2', 'Zelle', 'Bit') as sw2 \gset
select t.ok((select tier || rounds || community_id::text from swaps where id = :'sw2') = 'circle1' || :'c2',
  'a vouch given in one community counts in another you both belong to');

select t.as_user(:F); select set_member_role(:'c2', :B, 'banned');
select t.as_user(:A);
select t.ok(trust_tier(:A, :B) = 'circle', 'still circle: A and B are both approved in the first community');
select t.as_user(:A); select set_member_role(:'c1', :B, 'banned');
select t.ok(trust_tier(:A, :B) = 'new', 'no approved community in common: the vouch stops counting');
select set_member_role(:'c1', :B, 'member');
select t.as_user(:F); select set_member_role(:'c2', :B, 'member');
select t.as_user(:A);
select t.ok(trust_tier(:A, :B) = 'circle', 'counts again once they share a community');

------------------------------------------------------------------------------
-- People you know, and what's waiting in each community
------------------------------------------------------------------------------

select t.as_user(:A);
select t.ok((select string_agg(display_name || ':' || array_to_string(communities, '+'), ',' order by display_name) from people_you_know())
            = 'Dina:Jerusalem swaps+Old City,Freida:Old City,Shira:Jerusalem swaps',
  'people you know: approved people in shared communities, not the banned, unverified or Browse joiners');
select t.ok((select i_know and knows_me from people_you_know() where display_name = 'Dina'), 'marks who knows whom');
select t.as_user(:G);
select t.ok((select count(*) from people_you_know()) = 0, 'a Browse joiner knows no one yet');
select t.as_user(:B);
select t.ok((select n from todo_counts() where community_id = :'c2') = 1, 'waiting on you, per community');

------------------------------------------------------------------------------
-- Feedback: general feedback goes to the app owners; reports about a person also to its admins
------------------------------------------------------------------------------

select t.as_user(:B);
select send_feedback('idea', 'A dark mode toggle', null, :'c1') as fb_idea \gset
select t.expect_error($$select send_feedback('idea', '   ')$$, 'Write a few words');
select t.expect_error($$select send_feedback('idea', 'x', 'someone-else/x.png')$$, 'Bad screenshot path');
select report_person(:'c1', :C, 'no_show', 'Did not send the shekels, phone 050-1234567') as fb_rep \gset
select report_person(:'c1', :A, 'admin', 'Ignores reports') as fb_adm \gset
select t.expect_error(format($$select report_person(%L, %L, 'scam', 'x')$$, :'c2', :D), 'not in this community');
select t.expect_error(format($$select report_person(%L, %L, 'scam', 'x')$$, :'c1', :B), 'cannot report yourself');
select t.ok((select count(*) from feedback) = 3, 'the sender sees what they sent');

select t.as_user(:A);
select t.ok((select string_agg(kind || ':' || reason, ',') from feedback) = 'report:no_show',
  'admin sees the report about a member, not the general feedback or the complaint about them');
select t.ok((select string_agg(about_name || ':' || from_name, ',') from list_feedback()) = 'Shira:Dina', 'and in the Admin tab');
select t.as_user(:C);
select t.ok((select count(*) from feedback) = 0, 'the reported person and other members see none of it');
select t.as_user(:F);
select t.ok((select count(*) from feedback) = 0, 'admins of other communities see none of it');
select t.ok((select count(*) from list_feedback()) = 0, 'nor in their Admin tab');
select t.as_user(:H);
select t.ok((select count(*) from feedback) = 3 and (select count(*) from list_feedback()) = 3, 'the app owner sees everything');
select t.ok((select count(*) from list_feedback('report')) = 2, 'filter by type');

reset role;
select t.ok((select string_agg(p.display_name, ',') from email_outbox o join profiles p on p.id = o.user_id
             where o.kind = 'person_report') = 'Admin', 'report emailed to the community admin only');
select t.ok((select bool_and(payload::text !~ '050|send the shekels') from email_outbox where kind = 'person_report'),
  'report emails carry names and the reason, not what was written');
set role authenticated;

------------------------------------------------------------------------------
-- "How did it go?" after a swap
------------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claims', '{}', false);  -- a background change, not a person acting
update swap_steps set done_at = now() where swap_id = :'sw2';
update swaps set status = 'done', finished_at = now() where id = :'sw2';
set role authenticated;
select t.as_user(:A);
select t.ok((select count(*) from swaps_to_rate() where swap_id = :'sw2') = 1, 'finished swap asks how it went');
select rate_swap(:'sw2', 'up', 'Quick and easy');
select rate_swap(:'sw2', 'down', 'changed my mind');
select t.ok((select count(*) from swaps_to_rate() where swap_id = :'sw2') = 0, 'asked once per swap');
select t.as_user(:B);
select rate_swap(:'sw2', null);
select t.ok((select count(*) from swaps_to_rate() where swap_id = :'sw2') = 0, 'dismissing counts as answered');
select t.as_user(:H);
select t.ok((select string_agg(coalesce(rating, 'dismissed'), ',' order by rating) from feedback where kind = 'swap' and swap_id = :'sw2')
            = 'up,dismissed', 'one answer each, the first one kept');
select t.as_user(:C);
select t.expect_error(format($$select rate_swap(%L, 'up')$$, :'sw2'), 'Not your swap');

------------------------------------------------------------------------------
-- The survey email: once, 3 days after a person's first finished swap
------------------------------------------------------------------------------

reset role;
delete from email_outbox;
update email_prefs set surveys = false where user_id = :C;
select count(distinct u) as swappers from (
  select requester u from swaps where status = 'done' union select taker from swaps where status = 'done') x \gset
select t.ok(enqueue_surveys(now() + interval '2 days') = 0, 'not before 3 days after the first finished swap');
select enqueue_surveys(now() + interval '4 days') as n1 \gset
select t.ok((select count(*) from email_outbox where kind = 'survey') = :'swappers' - 1, 'every swapper who allows surveys gets it');
select t.ok((select count(*) from email_outbox where kind = 'survey' and user_id = :C) = 0, 'Surveys switch respected');
select t.ok(enqueue_surveys(now() + interval '5 days') = 0 and enqueue_surveys(now() + interval '60 days') = 0, 'the survey email is sent once');

select token as a_token from email_prefs where user_id = :A \gset
set role anon;
select t.ok((survey_status(:'a_token')->>'answered')::boolean = false, 'survey link works without signing in');
select t.expect_error(format($$select submit_survey('{"ease": 9}', %L)$$, :'a_token'), 'from 1 to 5');
select t.expect_error(format($$select submit_survey('{}', %L)$$, :'a_token'), 'at least one');
select submit_survey('{"ease": 4, "trust": 5, "looks": 3, "missing": "Hebrew", "recommend": "yes"}', :'a_token', true);
select t.expect_error(format($$select submit_survey('{"ease": 1}', %L)$$, :'a_token'), 'already answered');
select t.expect_error($$select submit_survey('{"ease": 1}', gen_random_uuid())$$, 'not valid');
reset role;
select t.ok((select user_id is null and answers->>'missing' = 'Hebrew' from feedback where kind = 'survey'), 'anonymous answers carry no name');
select t.ok(enqueue_surveys(now() + interval '90 days') = 0, 'answered: never asked again');
set role authenticated;
select t.as_user(:B);
select submit_survey('{"recommend": "maybe"}');
select t.as_user(:H);
select t.ok((select count(*) from feedback where kind = 'survey' and user_id = :B) = 1, 'signed in, with their name if they want');

------------------------------------------------------------------------------
-- Usage reports
------------------------------------------------------------------------------

select t.as_user(:A);
select t.ok((select count(*) from community_stats(:'c1')) = 8, '8 weeks of totals for the admin');
select t.expect_error(format($$select * from community_stats(%L)$$, :'c2'), 'Only admins');
select t.expect_error($$select * from community_stats(null)$$, 'Only admins');
select t.as_user(:B);
select t.expect_error(format($$select * from community_stats(%L)$$, :'c1'), 'Only admins');
select t.as_user(:F);
select t.ok((select sum(swaps_finished) = 1 and sum(usd_volume) = 50 and sum(ils_volume) = 180 and sum(thumbs_up) = 1
               and sum(requests) = 2 and sum(requests_with_offer) = 1 and sum(new_members) = 4 and sum(approved) = 2
             from community_stats(:'c2')), 'Old City: the right totals');
select t.ok((select week_start = ((now() at time zone 'Asia/Jerusalem')::date - extract(dow from now() at time zone 'Asia/Jerusalem')::int)
             from community_stats(:'c2') order by week_start desc limit 1), 'weeks start on Sunday, Israel time');
reset role;
select count(*) as all_swaps from swaps \gset
set role authenticated;
select t.as_user(:H);
select t.ok((select sum(swaps_started) = :all_swaps from community_stats(null)), 'the app owner sees all communities');
select t.ok((select count(*) from swaps) = 0, 'but not the swaps themselves');
select t.ok((select count(*) from community_stats(null, 26)) = 26, 'up to 26 weeks');

reset role;
-- The next Sunday at 9:30 in Israel.
select (date_trunc('day', now() at time zone 'Asia/Jerusalem')
        + make_interval(days => (7 - extract(dow from now() at time zone 'Asia/Jerusalem')::int) % 7)
        + case when extract(dow from now() at time zone 'Asia/Jerusalem') = 0
                    and (now() at time zone 'Asia/Jerusalem')::time > '09:30' then interval '7 days' else interval '0' end
        + interval '9 hours 30 minutes') at time zone 'Asia/Jerusalem' as sunday \gset
delete from email_outbox;
select t.ok(enqueue_weekly(:'sunday'::timestamptz - interval '1 day') = 0, 'only on Sunday');
select t.ok(enqueue_weekly(:'sunday'::timestamptz - interval '3 hours') = 0, 'only in the morning');
select t.ok(enqueue_weekly(:'sunday') = 2, 'one weekly report per admin per community');
select t.ok((select string_agg(p.display_name || ':' || (o.payload->>'community'), ',' order by p.display_name)
             from email_outbox o join profiles p on p.id = o.user_id where o.kind = 'weekly')
            = 'Admin:Jerusalem swaps,Freida:Old City', 'the weekly report goes only to admins');
select t.ok(enqueue_weekly(:'sunday'::timestamptz + interval '1 hour') = 0, 'once a week');
update email_prefs set weekly = false where user_id = :F;
delete from email_outbox;
select t.ok(enqueue_weekly(:'sunday') = 1, 'admins can turn it off');
select t.ok((select payload->'week' ? 'swaps_finished' and payload->'prev' ? 'swaps_finished' from email_outbox where kind = 'weekly'),
  'last week''s numbers and the week before');
select t.ok(not exists (select 1 from email_outbox where payload::text ~ '@|050-|receipt|Hapoalim'),
  'no contact or payment details in any email');

-- Banned people get no admin emails for that community; set-up still checks the lists.
set role authenticated;
select t.as_user(:G);
select t.expect_error($$select * from community_stats(null)$$, 'Only admins');
select t.expect_error($$select * from list_reports(gen_random_uuid())$$, 'Only admins');
reset role;
