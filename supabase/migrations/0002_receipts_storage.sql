-- Private bucket for payment receipt screenshots.
-- Files live at receipts/<swap id>/<file>; only the two people in that swap can
-- upload or view them.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create policy "swap parties upload receipts" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and exists (
      select 1 from public.swaps s
      where s.id::text = (storage.foldername(name))[1]
        and auth.uid() in (s.requester, s.taker)
        and s.status = 'active'
    )
  );

create policy "swap parties view receipts" on storage.objects for select to authenticated
  using (
    bucket_id = 'receipts'
    and exists (
      select 1 from public.swaps s
      where s.id::text = (storage.foldername(name))[1]
        and auth.uid() in (s.requester, s.taker)
    )
  );
