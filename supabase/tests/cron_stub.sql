-- Minimal stand-ins for Supabase Vault and pg_net, so 0008 can be tested on plain Postgres.
-- Not used in production. net.http_post records each call instead of sending it.
create schema if not exists vault;
create table if not exists vault.decrypted_secrets (name text primary key, decrypted_secret text);
create schema if not exists net;
create table if not exists net.calls (id bigserial primary key, url text not null, headers jsonb);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}',
                                         timeout_milliseconds int default 5000) returns bigint
language plpgsql as $$
declare i bigint;
begin
  if url ~ '[<>]' then raise exception 'invalid URL "%": Bad hostname', url; end if;  -- as pg_net does
  insert into net.calls (url, headers) values (url, headers) returning id into i;
  return i;
end $$;
