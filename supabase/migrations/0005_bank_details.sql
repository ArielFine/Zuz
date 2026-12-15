-- Bank details, one set per currency: a US account for dollars and an Israeli
-- account for shekels. Shown only to the other person in an open swap, like the
-- other payment handles. Never included in emails.

create table public.bank_details (
  user_id  uuid not null references public.profiles (id) on delete cascade,
  currency public.currency not null,
  holder   text not null check (length(trim(holder)) between 2 and 80),   -- name on the account
  bank     text not null check (length(trim(bank)) between 2 and 60),     -- bank name (and number in Israel)
  branch   text check (length(branch) <= 20),                             -- Israel: snif number
  routing  text check (routing ~ '^[0-9]{9}$'),                           -- US: ABA routing number
  account  text not null check (length(trim(account)) between 2 and 34),
  updated_at timestamptz not null default now(),
  primary key (user_id, currency),
  check ((currency = 'USD' and routing is not null and branch is null)
      or (currency = 'ILS' and branch is not null and routing is null))
);

alter table public.bank_details enable row level security;
create policy "own bank details" on public.bank_details for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "counterparty sees bank details" on public.bank_details for select to authenticated
  using (exists (
    select 1 from public.swaps s
    where s.status in ('active', 'disputed')
      and ((s.requester = auth.uid() and s.taker = user_id)
        or (s.taker = auth.uid() and s.requester = user_id))
      -- only the account this person receives into, and only for a bank-transfer leg
      and ((user_id = s.requester and currency = s.want) or (user_id = s.taker and currency <> s.want))
      and ((currency = 'USD' and s.usd_method = 'Bank transfer')
        or (currency = 'ILS' and s.ils_method = 'Bank transfer'))
  ));
grant select, insert, update, delete on public.bank_details to authenticated;
