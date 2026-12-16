-- Private bucket for feedback and report screenshots.
-- Files live at feedback/<user id>/<file>. People upload only into their own folder; a file
-- can be opened by whoever sent it and by whoever may read the feedback it belongs to
-- (app owners, and a community's admins for reports about a person).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('feedback', 'feedback', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create policy "upload own feedback screenshots" on storage.objects for insert to authenticated
  with check (bucket_id = 'feedback' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "view feedback screenshots" on storage.objects for select to authenticated
  using (
    bucket_id = 'feedback'
    and ((storage.foldername(name))[1] = auth.uid()::text
         or exists (select 1 from public.feedback f
                    where f.screenshot_path = name and public.can_read_feedback(f)))
  );
