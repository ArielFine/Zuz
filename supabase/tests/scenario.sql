-- End-to-end checks of the trust rules. Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on

create schema t;
grant usage on schema t to authenticated, service_role, anon;
create function t.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u)::text, false)
$$;
-- Runs a statement and fails the test unless it raises an error matching `pat`.
create function t.expect_error(stmt text, pat text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlerrm !~* pat then raise exception 'Wrong error for %: %', stmt, sqlerrm; end if;
    raise notice 'ok (refused): %', pat; return;
  end;
  raise exception 'Expected an error matching "%" from: %', pat, stmt;
end $$;
create function t.ok(cond boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;
grant execute on all functions in schema t to authenticated, service_role, anon;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-00000000000a'),  -- admin
  ('00000000-0000-0000-0000-00000000000b'),  -- Dina, admin vouches for her
  ('00000000-0000-0000-0000-00000000000c'),  -- Shira, Dina vouches for her
  ('00000000-0000-0000-0000-00000000000d'),  -- stranger
  ('00000000-0000-0000-0000-00000000000e');  -- pending applicant

\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
\set D '''00000000-0000-0000-0000-00000000000d'''
\set E '''00000000-0000-0000-0000-00000000000e'''

-- Everyone signs in with an email address (Google), so the email rules can be checked.
update auth.users set email = 'user-' || right(id::text, 1) || '@example.test';

set role authenticated;

-- Setup: admin creates the community, others join with the code.
select t.as_user(:A);
select public.create_community('Jerusalem swaps', 'Admin', 'Baka') \gset c_
-- The app reads the new profile straight after this (the live bug: permission denied).
select t.ok((select display_name from profiles where id = :A) = 'Admin', 'creator can read own profile');
select t.ok((select role from community_members where user_id = :A) = 'admin', 'creator is the admin');
select invite_code(:'c_create_community') as code \gset
select t.ok(:'code' ~ '^[0-9A-F]{8}$', 'invite code generated');

select t.as_user(:B); select join_community(:'code', 'Dina', 'Katamon');
select t.as_user(:C); select join_community(lower(:'code'), 'Shira', 'Rechavia');
select t.as_user(:D); select join_community(:'code', 'Stranger', 'Ramot');
select t.as_user(:E); select join_community(:'code', 'Pending', 'Talpiot');
select t.expect_error($$select join_community('NOPE', 'x y', null)$$, 'does not match');

-- Unverified people get in straight away: they see the people in the community...
select t.ok((select count(*) from profiles) = 5, 'unverified member sees the community and other unverified people');
-- ...but can't post until an admin approves them.
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods) values (my_community(), 'USD', 10, 3.6, '{Zelle}', '{Bit}')$$, 'needs admin approval');
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods) values (gen_random_uuid(), 'USD', 10, 3.6, '{Zelle}', '{Bit}')$$, 'row-level security|needs admin approval');

-- Members cannot promote themselves.
select t.expect_error($$update profiles set role = 'admin' where id = auth.uid()$$, 'permission denied');
select t.expect_error($$select set_member_role(auth.uid(), 'admin')$$, 'Only admins');

select t.as_user(:A);
select t.ok((select count(*) from community_members where role = 'pending') = 4, 'admin sees pending applicants');
select set_member_role(:B, 'member'), set_member_role(:C, 'member'), set_member_role(:D, 'member');

-- Each person who joined: an email to the admin, and to nobody else.
reset role;
select t.ok((select count(*) from email_outbox where kind = 'new_member') = 4
        and (select bool_and(user_id = :A) from email_outbox where kind = 'new_member'),
  'new-member emails go to the admin only, one per person');
set role authenticated;

-- Vouches: A -> B, B -> C.
insert into vouches (voucher, vouchee) values (:A, :B);
select t.as_user(:B); insert into vouches (voucher, vouchee) values (:B, :C);
select t.expect_error(format($$insert into vouches (voucher, vouchee) values (%L, %L)$$, :C, :A), 'row-level security');
select t.expect_error(format($$insert into vouches (voucher, vouchee) values (%L, %L)$$, :B, :E), 'row-level security|share a community');

select t.as_user(:A);
select t.ok(trust_tier(:A, :B) = 'circle', 'A trusts B: circle');
select t.ok(trust_tier(:A, :C) = 'fof', 'A to C: friend of friend');
select t.ok(mutuals(:A, :C) = '{Dina}', 'mutual friend named');
select t.ok(trust_tier(:A, :D) = 'new', 'A to D: not connected');
select t.ok(trust_tier(:B, :A) = 'new', 'vouching is one-way');

-- Payment handles.
select t.as_user(:D); insert into payment_methods values (:D, 'Bit', '050-555-0101');
select t.as_user(:A); insert into payment_methods values (:A, 'Zelle', 'admin@example.com');
select t.ok((select count(*) from payment_methods) = 1, 'handles hidden from non-counterparties');

-- A posts: wants 1500 shekels, pays dollars by Zelle or Bit. And a circle-only post.
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods, filled) values (my_community(), 'ILS', 1500, 3.6, '{Zelle}', '{Bit}', 1500)$$, 'row-level security');
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods) values (my_community(), 'ILS', 1500, 3.6, '{Bit}', '{Bit}')$$, 'usd_methods_check');
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods) values (my_community(), 'ILS', 1500, 3.6, '{Zelle}', '{Zelle}')$$, 'ils_methods_check');
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods, note)
  values (my_community(), 'ILS', 1500, 3.6, '{Zelle}', '{Bit,Cash}', 'Rent') returning id as r1 \gset
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods, visibility)
  values (my_community(), 'USD', 100, 3.6, '{Cash}', '{Cash}', 'circle') returning id as r2 \gset
select t.expect_error(format($$update requests set filled = 0 where id = %L$$, :'r1'), 'permission denied');

select t.as_user(:D);
select t.ok((select count(*) from list_requests()) = 1, 'stranger does not see circle-only post');
select t.ok((select tier from list_requests()) = 'new', 'board shows tier');
select t.expect_error(format($$select take_request(%L, 'Cash', 'Cash')$$, :'r2'), 'not available');
select t.expect_error(format($$select make_offer(%L, 100, 'Cash', 'Bit')$$, :'r1'), 'did not list Cash for dollars');
-- Stranger tries the whole 1500 (about $417): over the cap.
select t.expect_error(format($$select take_request(%L, 'Zelle', 'Bit')$$, :'r1'), 'capped at \$250');
select make_offer(:'r1', 800, 'Zelle', 'Bit', 'Tonight') as o1 \gset

select t.as_user(:B);
select t.ok((select count(*) from list_requests()) = 2, 'circle member sees circle-only post');
select make_offer(:'r1', 700, 'Zelle', 'Cash') as o2 \gset
select t.expect_error(format($$select accept_offer(%L)$$, :'o2'), 'Not your offer');

-- A accepts both. Stranger's swap: 3 rounds, stranger sends first.
select t.as_user(:A);
select t.ok((select count(*) from list_incoming_offers()) = 2, 'requester sees both offers');
select t.ok((select tier from list_incoming_offers() where from_user = :D) = 'new', 'offer shows trust tier');
select accept_offer(:'o1') as s1 \gset
select accept_offer(:'o2') as s2 \gset
select t.ok((select status from requests where id = :'r1') = 'filled', 'request filled after two partial offers');
select t.ok((select rounds || tier || (first_sender = :D)::text from swaps where id = :'s1') = '3newtrue',
  'stranger swap: 3 rounds, they send first');
-- B is in A's circle but A is not in B's: the weaker side wins, so fof/new rules apply.
select t.ok((select tier from swaps where id = :'s2') = 'new', 'one-way trust uses the weaker side');
select t.ok((select usd_method || '/' || ils_method || rounds from swaps where id = :'s2') = 'Zelle/Cash3', 'one cash side still runs in rounds');
select t.ok((select sum(amount) from swap_steps where swap_id = :'s1' and kind = 'send' and currency = 'ILS') = 800, 'round amounts add up (ILS)');
select t.ok((select sum(amount) from swap_steps where swap_id = :'s1' and kind = 'send' and currency = 'USD') = 222.22, 'round amounts add up (USD)');
select t.ok((select count(*) from payment_methods) = 2, 'handles visible to counterparty during swap');

-- Order is enforced.
select t.expect_error(format($$select complete_step(%L, 1, 1)$$, :'s1'), 'for the other person');
select t.expect_error(format($$select complete_step(%L, 1, 4)$$, :'s1'), 'for the other person|not marked');

select t.as_user(:D);
select t.expect_error(format($$select complete_step(%L, 1, 1)$$, :'s1'), 'receipt');
select t.expect_error(format($$select complete_step(%L, 1, 1, 'elsewhere/x.png')$$, :'s1'), 'Bad receipt');
select t.expect_error(format($$select complete_step(%L, 2, 1, %L)$$, :'s1', :'s1' || '/r.png'), 'earlier steps');
select complete_step(:'s1', 1, 1, :'s1' || '/r1.png');
select t.expect_error(format($$select cancel_swap(%L)$$, :'s1'), 'already been sent');

-- Run the rest of the stranger swap.
do $$
declare st record; sw uuid := (select id from swaps where first_sender = '00000000-0000-0000-0000-00000000000d');
begin
  for st in select * from swap_steps where swap_id = sw and done_at is null order by round, seq loop
    perform t.as_user(st.actor);
    perform complete_step(sw, st.round, st.seq, case when st.kind = 'send' then sw::text || '/r.png' end);
  end loop;
end $$;
select t.as_user(:A);
select t.ok((select status from swaps where id = :'s1') = 'done', 'stranger swap completes');
select t.ok(completed_swaps(:D) = 1, 'completed count goes up');

-- Every "I sent it" emailed the other side: 3 to A (from D), 3 to D (from A).
reset role;
select t.ok((select count(*) filter (where user_id = :A) || '/' || count(*) filter (where user_id = :D)
             from email_outbox where kind = 'money_sent' and ref = :'s1') = '3/3',
  'money-sent emails go to the person receiving, once per payment');
set role authenticated;

-- Cancel the other swap before anything is sent: amount goes back on the board.
select cancel_swap(:'s2');
select t.ok((select status || filled from requests where id = :'r1') = 'open800.00', 'cancel releases the amount');
select t.ok((select status from offers where id = :'o2') = 'withdrawn', 'cancelled offer marked withdrawn');

-- Report freezes a swap.
select t.as_user(:C);
select take_request(:'r1', 'Zelle', 'Bit') as s3 \gset
select t.ok((select tier || rounds from swaps where id = :'s3') = 'new3', 'C to A: new both ways, 3 rounds');
select report_swap(:'s3', 'They never sent round 1');
select t.expect_error('select * from list_reports()', 'Only admins');
select t.expect_error(format($$select complete_step(%L, 1, 1, %L)$$, :'s3', :'s3' || '/r.png'), 'disputed');
select t.as_user(:A);
select t.ok((select count(*) from reports) = 1, 'admin sees the report');
select t.ok((select steps_total from list_reports()) = 12, 'admin report list shows the swap');
select t.expect_error(format($$select resolve_report(id, 'banana') from reports$$), 'Unknown outcome');
select resolve_report(id, 'cancelled') from reports;

-- Circle swap: one round, any order.
reset role;
insert into vouches values (:B, :A);  -- now mutual
set role authenticated;
select t.as_user(:A);
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods)
  values (my_community(), 'USD', 50, 3.6, '{Zelle}', '{Bit}') returning id as r3 \gset
select t.as_user(:B);
select take_request(:'r3', 'Zelle', 'Bit') as s4 \gset
select t.ok((select tier || rounds from swaps where id = :'s4') = 'circle1', 'circle swap: one round');
select t.as_user(:B);
update email_prefs set swaps = false;  -- B turns swap emails off
select t.as_user(:A);
select complete_step(:'s4', 1, 3);  -- A sends without waiting, no receipt needed
select t.as_user(:B);
select complete_step(:'s4', 1, 1);
reset role;
select t.ok((select count(*) filter (where user_id = :A) || '/' || count(*) filter (where user_id = :B)
             from email_outbox where kind = 'money_sent' and ref = :'s4') = '1/0',
  'no swap emails to someone who switched them off');

-- "Your turn" reminders: both A and B now have to confirm. Nothing for 24 hours, then
-- one reminder (A only: B switched swap emails off), then nothing again for a day.
select t.ok(enqueue_reminders(now()) = 0, 'no reminder while the swap is fresh');
select enqueue_reminders(now() + interval '25 hours') as queued \gset
select t.ok(:queued = 1
        and (select user_id from email_outbox where kind = 'your_turn' and ref = :'s4') = :A,
  'reminder after 24 quiet hours, to whoever has a step');
select t.ok(enqueue_reminders(now() + interval '30 hours') = 0, 'at most one reminder a day per swap');
select t.ok(enqueue_reminders(now() + interval '50 hours') = 1, 'next reminder the day after');
select t.ok((select (payload->>'action') || (payload->>'other_name') from email_outbox where kind = 'your_turn' limit 1) = 'confirmDina',
  'reminder says what to do and with whom');
set role authenticated;

-- Banned members lose access.
select t.as_user(:A); select set_member_role(:D, 'banned');
select t.as_user(:D);
select t.ok((select count(*) from list_requests()) = 0, 'banned member sees no requests');
select t.expect_error('select nudge_admins()', 'removed your access');

------------------------------------------------------------------------------
-- Unverified members: can browse, can't do anything that moves money or trust
------------------------------------------------------------------------------

select t.as_user(:A);
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods)
  values (my_community(), 'USD', 100, 3.6, '{Zelle}', '{Bit}') returning id as r5 \gset

select t.as_user(:E);
select t.ok((select count(*) from list_requests() where id = :'r5') = 1, 'unverified member can browse the board');
insert into payment_methods values (:E, 'Bit', '050-555-0109');
update profiles set area = 'Talpiot' where id = :E;
select t.ok((select count(*) from payment_methods) = 1, 'unverified member can set up their profile');
select t.expect_error($$insert into requests (community_id, want, amount, rate, usd_methods, ils_methods) values (my_community(), 'USD', 10, 3.6, '{Zelle}', '{Bit}')$$, 'needs admin approval');
select t.expect_error(format($$select make_offer(%L, 20, 'Zelle', 'Bit')$$, :'r5'), 'needs admin approval');
select t.expect_error(format($$select take_request(%L, 'Zelle', 'Bit')$$, :'r5'), 'needs admin approval');
select t.expect_error(format($$insert into vouches (voucher, vouchee) values (%L, %L)$$, :E, :A), 'needs admin approval');

-- Accepting an offer and ticking off a swap step: E is approved for a moment to get
-- into that position, then the admin sets them back to unverified.
select t.as_user(:A); select set_member_role(:E, 'member');
select t.as_user(:E);
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods)
  values (my_community(), 'USD', 50, 3.6, '{Zelle}', '{Bit}') returning id as re \gset
select t.as_user(:B);
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods)
  values (my_community(), 'USD', 40, 3.6, '{Zelle}', '{Bit}') returning id as rb \gset
select make_offer(:'re', 20, 'Zelle', 'Bit') as ob \gset
select t.as_user(:E);
select take_request(:'rb', 'Zelle', 'Bit') as se \gset
select t.ok((select first_sender from swaps where id = :'se') = :E, 'E sends first in their swap');
select t.as_user(:A); select set_member_role(:E, 'pending');
select t.as_user(:E);
select t.expect_error(format($$select accept_offer(%L)$$, :'ob'), 'needs admin approval');
select t.expect_error(format($$select complete_step(%L, 1, 1, %L)$$, :'se', :'se' || '/r.png'), 'needs admin approval');
select t.as_user(:B);
select t.expect_error(format($$select make_offer(%L, 10, 'Zelle', 'Bit')$$, :'re'), 'That person still needs admin approval|needs admin approval');
select t.expect_error(format($$insert into vouches (voucher, vouchee) values (%L, %L)$$, :B, :E), 'row-level security|share a community');
select t.ok((select role from community_members where user_id = :E) = 'pending', 'members see the unverified label');
select t.ok((select tier || rounds from swaps where id = :'se') = 'new3', 'trust rules unchanged: new, 3 rounds');

------------------------------------------------------------------------------
-- Nudging the admins: once a day
------------------------------------------------------------------------------

select t.as_user(:E);
select nudge_admins();
select t.expect_error('select nudge_admins()', 'already nudged the admins today');
select t.ok((select count(*) from nudges) = 1, 'second nudge in a day is refused');
select t.as_user(:B);
select t.ok((select count(*) from nudges) = 0, 'members do not see nudges');
select t.expect_error('select nudge_admins()', 'already approved');
select t.as_user(:A);
select t.ok((select count(*) from nudges) = 1, 'admin sees the nudge');
reset role;
select t.ok((select count(*) from email_outbox where kind = 'nudge') = 1
        and (select user_id from email_outbox where kind = 'nudge') = :A, 'nudge emails the admin');
update nudges set created_at = now() - interval '25 hours';
set role authenticated;
select t.as_user(:E);
select nudge_admins();
select t.ok((select count(*) from nudges) = 2, 'can nudge again the next day');

------------------------------------------------------------------------------
-- Bank details: only the account the other side pays into, during a bank-transfer swap
------------------------------------------------------------------------------

select t.as_user(:A);
select t.expect_error($$insert into bank_details (user_id, currency, holder, bank, routing, account) values (auth.uid(), 'USD', 'Avi A', 'Chase', '123', '55555')$$, 'routing_check|bank_details');
insert into bank_details (user_id, currency, holder, bank, routing, account) values (:A, 'USD', 'Avi A', 'Chase', '021000021', '55555');
insert into bank_details (user_id, currency, holder, bank, branch, account) values (:A, 'ILS', 'Avi A', '12 Hapoalim', '600', '123456');
insert into requests (community_id, want, amount, rate, usd_methods, ils_methods)
  values (my_community(), 'USD', 30, 3.6, '{"Bank transfer"}', '{Bit}') returning id as r7 \gset
select t.as_user(:B);
insert into bank_details (user_id, currency, holder, bank, routing, account) values (:B, 'USD', 'Dina B', 'Citi', '021000089', '77777');
select t.ok((select count(*) from bank_details where user_id = :A) = 0, 'bank details hidden outside a swap');
select take_request(:'r7', 'Bank transfer', 'Bit') as s7 \gset
select t.ok((select string_agg(currency::text, ',') from bank_details where user_id = :A) = 'USD',
  'payer sees only the account they pay into');
select t.as_user(:A);
select t.ok((select count(*) from bank_details where user_id = :B) = 0, 'no bank details for the Bit side');
select t.as_user(:C);
select t.ok((select count(*) from bank_details where user_id = :A) = 0, 'others never see bank details');

------------------------------------------------------------------------------
-- The morning update
------------------------------------------------------------------------------

reset role;
-- The next 8:30 in Israel, and everything so far made older than a day.
select case when (now() at time zone 'Asia/Jerusalem')::time < '08:30' then
         (date_trunc('day', now() at time zone 'Asia/Jerusalem') + interval '8 hours 30 minutes') at time zone 'Asia/Jerusalem'
       else (date_trunc('day', now() at time zone 'Asia/Jerusalem') + interval '1 day 8 hours 30 minutes') at time zone 'Asia/Jerusalem'
       end as morning \gset
update requests set created_at = :'morning'::timestamptz - interval '30 hours';
update profiles set created_at = :'morning'::timestamptz - interval '30 hours';
update community_members set joined_at = :'morning'::timestamptz - interval '30 hours';
-- New overnight: an open request from A (area Baka), a circle-only one from Dina in
-- Rechavia, and E joined (unverified).
update requests set created_at = :'morning'::timestamptz - interval '2 hours' where id = :'r5';
insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods, area, visibility, created_at)
  values (:B, (select community_id from profiles where id = :B), 'ILS', 360, 3.6, '{Zelle}', '{Bit}', 'Rechavia', 'circle',
          :'morning'::timestamptz - interval '1 hour');
update profiles set created_at = :'morning'::timestamptz - interval '3 hours' where id = :E;
update community_members set joined_at = :'morning'::timestamptz - interval '3 hours' where user_id = :E;
update email_prefs set daily = false where user_id = :B;   -- B opted out

select t.ok(enqueue_daily(:'morning'::timestamptz - interval '2 hours') = 0, 'no morning update before 8am Israel time');
select t.ok(enqueue_daily(:'morning') = 3, 'morning update queued for 3 people');
select t.ok((select string_agg(p.display_name, ',' order by p.display_name) from email_outbox o join profiles p on p.id = o.user_id
             where o.kind = 'daily') = 'Admin,Pending,Shira',
  'right people: not the one who opted out, not the banned one');
select t.ok((select jsonb_array_length(payload->'sections'->0->'requests') || '/' || jsonb_array_length(payload->'sections'->0->'members')
             from email_outbox where kind = 'daily' and user_id = :A) = '1/1', 'admin: Dina''s circle post and the new member, not their own post');
select t.ok((select payload->'sections'->0->'requests'->0->>'name' || ',' || (payload->'sections'->0->'requests'->0->>'near') || ',' || (payload->'sections'->0->'requests'->1->>'name')
             from email_outbox where kind = 'daily' and user_id = :C) = 'Dina,true,Admin', 'requests in your own area come first');
select t.ok((select jsonb_array_length(payload->'sections'->0->'requests') || '/' || jsonb_array_length(payload->'sections'->0->'members')
             from email_outbox where kind = 'daily' and user_id = :E) = '1/0', 'unverified member: no circle-only posts, not themselves');
select t.ok((select payload->'sections'->0->'members'->0->>'unverified' from email_outbox where kind = 'daily' and user_id = :A) = 'true',
  'new members marked unverified');
select t.ok(enqueue_daily(:'morning'::timestamptz + interval '1 hour') = 0, 'one morning update a day');
select t.ok(enqueue_daily(:'morning'::timestamptz + interval '2 days') = 0, 'nothing new, no email');

-- No payment handles, bank details or receipts in any email.
select t.ok(not exists (select 1 from email_outbox where payload::text ~ '@|050-|receipt|Chase|Hapoalim|021000'),
  'emails carry names, amounts and links only');

------------------------------------------------------------------------------
-- Sending: only the server can claim emails; opt-outs are honoured at send time
------------------------------------------------------------------------------

set role authenticated;
select t.as_user(:A);
select t.expect_error('select * from email_outbox', 'permission denied');
select t.expect_error('select * from claim_emails(10)', 'permission denied');
update email_prefs set daily = false;  -- A opts out after the update was queued
reset role;
set role service_role;
create temp table claimed as select * from claim_emails(100);
select t.ok((select count(*) from claimed where kind = 'daily') = 2, 'opted out after queueing: not sent');
select t.ok((select bool_and(to_email like 'user-%@example.test') from claimed), 'sent to their sign-in email');
select finish_email(id, true, 'test-' || id) from claimed;
select t.ok((select count(*) from claim_emails(100)) = 0, 'sent emails are not handed out twice');
reset role;
select t.ok((select status from email_outbox where kind = 'daily' and user_id = :A) = 'skipped', 'opt-out logged as skipped');

-- Unsubscribe links work without signing in.
select token as c_token from email_prefs where user_id = :C \gset
set role anon;
select unsubscribe(:'c_token', 'swaps');
select t.expect_error($$select unsubscribe(gen_random_uuid(), 'daily')$$, 'not valid');
reset role;
select t.ok((select (not swaps) and daily from email_prefs where user_id = :C), 'unsubscribe link turns off just that list');

reset role;

------------------------------------------------------------------------------
-- Email set-up mistakes: the sender waits instead of failing, and admins can see it
------------------------------------------------------------------------------

reset role;
insert into vault.decrypted_secrets values ('zuz_cron_secret', 'cron-test-secret');
set role authenticated;
select t.as_user(:A);
select stuck as stuck0 from email_health() \gset
reset role;
insert into email_outbox (user_id, kind, list, dedupe_key, payload, created_at)
  values (:A, 'nudge', 'admin', 'test:stuck', '{}', now() - interval '20 minutes');
insert into email_outbox (user_id, kind, list, dedupe_key, payload, created_at)
  values (:A, 'nudge', 'admin', 'test:fresh', '{}', now() - interval '2 minutes');

select t.ok(zuz_kick_sender() is null and not exists (select 1 from net.calls), 'no functions address: sender skips');
insert into vault.decrypted_secrets values ('zuz_functions_url', 'https://<project-ref>.supabase.co/functions/v1');
select t.ok(zuz_kick_sender() is null and not exists (select 1 from net.calls), 'placeholder address: sender skips, no error');
update vault.decrypted_secrets set decrypted_secret = '  ' where name = 'zuz_functions_url';
select t.ok(zuz_kick_sender() is null, 'blank address: sender skips');

set role authenticated;
select t.as_user(:A);
select t.ok((select stuck = :stuck0 + 1 and setup_missing from email_health()),
  'admin sees the email waiting over 10 minutes (not the 2-minute one) and that set-up is missing');
select t.as_user(:B);
select t.expect_error('select * from email_health()', 'Only admins');
select t.expect_error('select zuz_kick_sender()', 'permission denied');
reset role;

update vault.decrypted_secrets set decrypted_secret = 'https://abcdefghijklmnop.supabase.co/functions/v1/'
  where name = 'zuz_functions_url';
select t.ok(zuz_kick_sender() is not null, 'real address: sender is called');
select t.ok((select url = 'https://abcdefghijklmnop.supabase.co/functions/v1/send-emails'
                    and headers->>'x-zuz-cron' = 'cron-test-secret' from net.calls), 'calls send-emails with the cron secret');

update email_outbox set status = 'failed', error = 'Resend 403: The mail.example.test domain is not verified',
  claimed_at = now() where dedupe_key = 'test:stuck';
set role authenticated;
select t.as_user(:A);
select t.ok((select stuck = :stuck0 and not setup_missing and failed >= 1 and last_error like 'Resend 403%' from email_health()),
  'admin sees the failure and its reason');
reset role;
