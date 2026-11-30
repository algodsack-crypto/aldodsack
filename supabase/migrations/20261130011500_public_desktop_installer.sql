insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('desktop-installers','desktop-installers',true,268435456,array['application/octet-stream'])
on conflict(id) do nothing;
