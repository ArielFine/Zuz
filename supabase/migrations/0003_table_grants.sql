-- Table privileges for signed-in users.
--
-- 0001 relied on Supabase's default privileges to let the API roles read tables.
-- Newer hosted projects don't grant those by default, so every direct read
-- failed with "permission denied" (first seen as "permission denied for table profiles"
-- right after creating a community). These are the privileges the app actually uses;
-- the row-level security policies in 0001 still decide which rows each person sees
-- or changes. No trust rule changes here.

grant select on public.communities, public.profiles, public.payment_methods, public.vouches,
  public.requests, public.offers, public.swaps, public.swap_steps, public.reports to authenticated;

-- Profile page: payment handles are saved and removed directly.
grant insert, update, delete on public.payment_methods to authenticated;
-- Vouching and un-vouching are direct inserts and deletes.
grant insert, delete on public.vouches to authenticated;
-- Already granted in 0001, repeated so this file alone states what the app needs:
grant insert on public.requests to authenticated;
grant update (display_name, area) on public.profiles to authenticated;
