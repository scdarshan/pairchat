-- PairChat: end-to-end encrypted chat for two devices. The server only ever stores ciphertext.
-- All access is through narrow security-definer functions; the tables are closed to direct access.
create table if not exists public.chat_spaces (
  space      text primary key check (space ~ '^[0-9a-f]{40}$'),
  devices    text[] not null default '{}',
  created_at timestamptz not null default now()
);
create table if not exists public.chat_msgs (
  seq        bigserial primary key,
  space      text not null references public.chat_spaces(space) on delete cascade,
  id         text not null,
  sender     text not null,
  iv         text not null,
  ct         text not null,
  created_at timestamptz not null default now(),
  unique (space, id)
);
create index if not exists chat_msgs_space_seq on public.chat_msgs (space, seq);
create table if not exists public.chat_marks (
  space     text not null references public.chat_spaces(space) on delete cascade,
  device    text not null,
  delivered bigint not null default 0,
  read      bigint not null default 0,
  primary key (space, device)
);
alter table public.chat_spaces enable row level security;
alter table public.chat_msgs enable row level security;
alter table public.chat_marks enable row level security;
revoke all on public.chat_spaces, public.chat_msgs, public.chat_marks from anon, authenticated;
revoke all on sequence public.chat_msgs_seq_seq from anon, authenticated;

create or replace function public.chat_space_exists(p_space text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.chat_spaces where space = p_space)
$$;

-- Registers a device in the space (max two devices ever). Creates the space on first call.
create or replace function public.chat_open(p_space text, p_device text) returns int
language plpgsql security definer set search_path = public as $$
declare d text[];
begin
  if p_space !~ '^[0-9a-f]{40}$' or p_device !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid'; end if;
  insert into public.chat_spaces (space) values (p_space) on conflict do nothing;
  select devices into d from public.chat_spaces where space = p_space for update;
  if p_device = any(d) then return cardinality(d); end if;
  if cardinality(d) >= 2 then raise exception 'chat full'; end if;
  update public.chat_spaces set devices = array_append(devices, p_device) where space = p_space;
  return cardinality(d) + 1;
end $$;

create or replace function public._chat_member(p_space text, p_device text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.chat_spaces where space = p_space and p_device = any(devices))
$$;

create or replace function public.chat_send(p_space text, p_device text, p_id text, p_iv text, p_ct text) returns json
language plpgsql security definer set search_path = public as $$
declare r public.chat_msgs;
begin
  if not public._chat_member(p_space, p_device) then raise exception 'not a member'; end if;
  if p_id !~ '^[A-Za-z0-9_-]{8,40}$' or length(p_iv) > 64 or length(p_ct) > 200000 then raise exception 'invalid message'; end if;
  insert into public.chat_msgs (space, id, sender, iv, ct) values (p_space, p_id, p_device, p_iv, p_ct)
    on conflict (space, id) do nothing returning * into r;
  if r.seq is null then select * into r from public.chat_msgs where space = p_space and id = p_id; return json_build_object('seq', r.seq, 'at', r.created_at); end if;
  perform realtime.send(jsonb_build_object('seq', r.seq, 'id', r.id, 'sender', r.sender, 'iv', r.iv, 'ct', r.ct, 'at', r.created_at), 'msg', 'chat:' || p_space, false);
  return json_build_object('seq', r.seq, 'at', r.created_at);
end $$;

create or replace function public.chat_history(p_space text, p_device text, p_before bigint default null, p_limit int default 60)
returns table (seq bigint, id text, sender text, iv text, ct text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public._chat_member(p_space, p_device) then return; end if;
  return query select t.seq, t.id, t.sender, t.iv, t.ct, t.created_at from (
    select m.* from public.chat_msgs m where m.space = p_space and (p_before is null or m.seq < p_before)
    order by m.seq desc limit least(greatest(p_limit, 1), 200)) t order by t.seq;
end $$;

create or replace function public.chat_since(p_space text, p_device text, p_after bigint)
returns table (seq bigint, id text, sender text, iv text, ct text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public._chat_member(p_space, p_device) then return; end if;
  return query select m.seq, m.id, m.sender, m.iv, m.ct, m.created_at from public.chat_msgs m
    where m.space = p_space and m.seq > p_after order by m.seq limit 500;
end $$;

create or replace function public.chat_mark(p_space text, p_device text, p_kind text, p_upto bigint) returns void
language plpgsql security definer set search_path = public as $$
declare m public.chat_marks;
begin
  if not public._chat_member(p_space, p_device) or p_kind not in ('delivered', 'read') then return; end if;
  insert into public.chat_marks (space, device, delivered, read) values (p_space, p_device, p_upto, case when p_kind = 'read' then p_upto else 0 end)
    on conflict (space, device) do update set
      delivered = greatest(public.chat_marks.delivered, excluded.delivered, case when p_kind = 'read' then p_upto else 0 end),
      read = greatest(public.chat_marks.read, case when p_kind = 'read' then p_upto else 0 end)
    returning * into m;
  perform realtime.send(jsonb_build_object('device', m.device, 'delivered', m.delivered, 'read', m.read), 'mark', 'chat:' || p_space, false);
end $$;

create or replace function public.chat_marks(p_space text, p_device text) returns table (device text, delivered bigint, read bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public._chat_member(p_space, p_device) then return; end if;
  return query select c.device, c.delivered, c.read from public.chat_marks c where c.space = p_space;
end $$;

-- Deletes every message (the client removes the encrypted files from storage first).
create or replace function public.chat_clear(p_space text, p_device text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public._chat_member(p_space, p_device) then raise exception 'not a member'; end if;
  delete from public.chat_msgs where space = p_space;
  update public.chat_marks set delivered = 0, read = 0 where space = p_space;
  perform realtime.send(jsonb_build_object('by', p_device), 'clear', 'chat:' || p_space, false);
end $$;

-- ---------------- push: let chat spaces use the same subscription tables / sender ----------------
create or replace function public.push_subscribe(p_hash text, p_device text, p_endpoint text, p_p256dh text, p_auth text, p_url text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_hash !~ '^[0-9a-f]{40}$' or p_device !~ '^[A-Za-z0-9_-]{8,64}$' or p_url !~ '^/[a-z0-9/_-]{0,60}$'
     or length(p_endpoint) not between 20 and 1000 or p_endpoint !~ '^https://'
     or length(p_p256dh) > 200 or length(p_auth) > 100 then raise exception 'invalid push subscription'; end if;
  if not (public.room_hash_exists(p_hash) or public.chat_space_exists(p_hash)) then raise exception 'unknown room'; end if;
  delete from public.push_subs where endpoint in (
    select endpoint from public.push_subs where room_hash = p_hash and endpoint <> p_endpoint
    order by created_at desc offset 7);
  insert into public.push_subs (endpoint, room_hash, device, p256dh, auth, url)
  values (p_endpoint, p_hash, p_device, p_p256dh, p_auth, p_url)
  on conflict (endpoint) do update set room_hash = excluded.room_hash, device = excluded.device,
    p256dh = excluded.p256dh, auth = excluded.auth, url = excluded.url, created_at = now();
end $$;

create or replace function public.push_targets(p_hash text, p_device text, p_event text)
returns table (endpoint text, p256dh text, auth text, url text)
language plpgsql security definer set search_path = public as $$
declare cool int; prev timestamptz;
begin
  if p_hash !~ '^[0-9a-f]{40}$' then return; end if;
  if p_event = 'chat' then
    if not public._chat_member(p_hash, p_device) then return; end if;
    return query select s.endpoint, s.p256dh, s.auth, s.url from public.push_subs s where s.room_hash = p_hash and s.device <> p_device;
    return;
  end if;
  if not public.room_hash_exists(p_hash) then return; end if;
  cool := case p_event when 'join' then 600 when 'draw' then 900 else null end;
  if cool is null then return; end if;
  select last_at into prev from public.push_log where room_hash = p_hash and event = p_event for update;
  if prev is not null and prev > now() - make_interval(secs => cool) then return; end if;
  if not exists (select 1 from public.push_subs s where s.room_hash = p_hash and s.device <> p_device) then return; end if;
  insert into public.push_log (room_hash, event, last_at) values (p_hash, p_event, now())
    on conflict (room_hash, event) do update set last_at = now();
  return query select s.endpoint, s.p256dh, s.auth, s.url from public.push_subs s
    where s.room_hash = p_hash and s.device <> p_device;
end $$;

revoke all on function public.chat_space_exists(text), public._chat_member(text,text), public.chat_open(text,text),
  public.chat_send(text,text,text,text,text), public.chat_history(text,text,bigint,int), public.chat_since(text,text,bigint),
  public.chat_mark(text,text,text,bigint), public.chat_marks(text,text), public.chat_clear(text,text) from public;
grant execute on function public.chat_space_exists(text), public.chat_open(text,text), public.chat_send(text,text,text,text,text),
  public.chat_history(text,text,bigint,int), public.chat_since(text,text,bigint), public.chat_mark(text,text,text,bigint),
  public.chat_marks(text,text), public.chat_clear(text,text) to anon, authenticated;
grant execute on function public.push_subscribe(text,text,text,text,text,text), public.push_targets(text,text,text) to anon, authenticated;

-- ---------------- storage: encrypted attachments ----------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat', 'chat', false, 16777216, array['application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = 16777216, allowed_mime_types = array['application/octet-stream'];
drop policy if exists "chat insert" on storage.objects;
drop policy if exists "chat select" on storage.objects;
drop policy if exists "chat delete" on storage.objects;
create policy "chat insert" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'chat' and public.chat_space_exists((storage.foldername(name))[1]));
create policy "chat select" on storage.objects for select to anon, authenticated
  using (bucket_id = 'chat' and public.chat_space_exists((storage.foldername(name))[1]));
create policy "chat delete" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'chat' and public.chat_space_exists((storage.foldername(name))[1]));
