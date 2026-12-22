-- USA Anime Club live chat foundation.
-- Messages are readable only for their first 12 hours and physically purged every minute.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 3 and 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists profiles_display_name_unique
  on public.profiles (lower(display_name));

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null check (char_length(name) between 3 and 48),
  description text not null default '' check (char_length(description) <= 180),
  topic text not null default 'Anime'
    check (char_length(topic) between 2 and 48),
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.rooms drop constraint if exists rooms_topic_check;
alter table public.rooms add constraint rooms_topic_check check (char_length(topic) between 2 and 48);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'moderator', 'member')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create index if not exists room_members_user_room_idx on public.room_members(user_id, room_id);

create table if not exists public.room_invites (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  max_uses integer not null default 50 check (max_uses between 1 and 500),
  use_count integer not null default 0 check (use_count >= 0),
  revoked_at timestamptz
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 3 and 24),
  body text not null default '' check (char_length(body) <= 500),
  is_spoiler boolean not null default false,
  media_path text,
  media_kind text check (media_kind in ('image', 'gif')),
  reactions jsonb not null default '{}'::jsonb check (jsonb_typeof(reactions) = 'object'),
  created_at timestamptz not null default now()
);

alter table public.messages add column if not exists media_path text;
alter table public.messages add column if not exists media_kind text;
alter table public.messages add column if not exists reactions jsonb not null default '{}'::jsonb;
alter table public.messages alter column body set default '';
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check check (
  char_length(body) <= 500 and (char_length(body) >= 1 or media_path is not null)
);
alter table public.messages drop constraint if exists messages_media_kind_check;
alter table public.messages add constraint messages_media_kind_check check (
  media_kind is null or media_kind in ('image', 'gif')
);

create index if not exists messages_room_recent_idx on public.messages(room_id, created_at desc);
create index if not exists messages_user_recent_idx on public.messages(user_id, created_at desc);
create index if not exists messages_expiration_idx on public.messages(created_at);

create table if not exists public.room_bans (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  reason text not null default '',
  created_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.message_reports (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null default 'Community report',
  created_at timestamptz not null default now(),
  unique (message_id, reporter_id)
);

create table if not exists public.message_reactions (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);
alter table public.message_reactions drop constraint if exists message_reactions_emoji_check;
alter table public.message_reactions add constraint message_reactions_emoji_check
  check (emoji in ('❤️', '😂', '😭', '😳', '😍', '😎', '✨', '🔥', '🙌', '🌸', '⭐', '🍜', '🐱', '🦊', '🤝', '👀', '💜', '☁️', '⚡', '🌙', '🍵', '💎'));
create index if not exists message_reactions_message_emoji_idx on public.message_reactions(message_id, emoji);

-- Object deletion runs through a scheduled Edge Function using the service
-- role. This private queue is populated by the message delete trigger below.
create table if not exists public.expired_chat_media (
  object_path text primary key,
  queued_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.room_invites enable row level security;
alter table public.messages enable row level security;
alter table public.room_bans enable row level security;
alter table public.message_reports enable row level security;
alter table public.message_reactions enable row level security;
alter table public.expired_chat_media enable row level security;
revoke all on public.expired_chat_media from anon, authenticated;
grant select, delete on public.expired_chat_media to service_role;

-- Members can send attached PNG, JPEG, WebP, or GIF files to a private bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 6291456, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "chat members can upload chat media" on storage.objects;
create policy "chat members can upload chat media" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and exists (
      select 1 from public.rooms r
      where r.id::text = (storage.foldername(name))[1]
        and (r.visibility = 'public' or exists (
          select 1 from public.room_members rm
          where rm.room_id = r.id and rm.user_id = (select auth.uid())
        ))
    )
  );

drop policy if exists "chat members can read chat media" on storage.objects;
create policy "chat members can read chat media" on storage.objects
  for select to authenticated using (
    bucket_id = 'chat-media'
    and exists (
      select 1 from public.messages m
      join public.rooms r on r.id = m.room_id
      where m.media_path = name
        and m.created_at > now() - interval '12 hours'
        and (r.visibility = 'public' or exists (
          select 1 from public.room_members rm
          where rm.room_id = r.id and rm.user_id = (select auth.uid())
        ))
    )
  );

drop policy if exists "chat members can remove their uploads" on storage.objects;
create policy "chat members can remove their uploads" on storage.objects
  for delete to authenticated using (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

drop policy if exists "members can read public profiles" on public.profiles;
create policy "members can read public profiles"
  on public.profiles for select to authenticated using (true);

drop policy if exists "members can read open rooms and rooms they joined" on public.rooms;
create policy "members can read open rooms and rooms they joined"
  on public.rooms for select to authenticated
  using (
    visibility = 'public'
    or exists (
      select 1 from public.room_members rm
      where rm.room_id = rooms.id and rm.user_id = (select auth.uid())
    )
  );

drop policy if exists "members can read their own room memberships" on public.room_members;
create policy "members can read their own room memberships"
  on public.room_members for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "room fans can read only fresh messages" on public.messages;
create policy "room fans can read only fresh messages"
  on public.messages for select to authenticated
  using (
    created_at > now() - interval '12 hours'
    and exists (
      select 1 from public.rooms r
      where r.id = messages.room_id
        and (
          r.visibility = 'public'
          or exists (
            select 1 from public.room_members rm
            where rm.room_id = r.id and rm.user_id = (select auth.uid())
          )
        )
    )
  );

create or replace function public.suggest_display_names()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_first text[] := array['Sunny', 'Moonlit', 'Tiny', 'Velvet', 'Pixel', 'Mochi', 'Dreamy', 'Cosmic', 'Mellow', 'Lucky', 'Cherry', 'Cloudy', 'Little', 'Sleepy', 'Starry', 'Nori'];
  v_second text[] := array['Kitsune', 'Senpai', 'Comet', 'Tangerine', 'Panda', 'Miso', 'Ramen', 'Sakura', 'Sprite', 'Otaku', 'Neko', 'Raccoon', 'Koi', 'Onigiri', 'Boba', 'Moon'];
  v_names text[] := array[]::text[];
  v_name text;
  v_attempt integer := 0;
begin
  if auth.uid() is null then raise exception 'Sign in before choosing a name'; end if;
  while cardinality(v_names) < 3 and v_attempt < 200 loop
    v_attempt := v_attempt + 1;
    v_name := v_first[1 + floor(random() * cardinality(v_first))::integer]
      || v_second[1 + floor(random() * cardinality(v_second))::integer]
      || floor(10000 + random() * 90000)::integer::text;
    if not (v_name = any(v_names)) and not exists (
      select 1 from public.profiles p where lower(p.display_name) = lower(v_name)
    ) then
      v_names := array_append(v_names, v_name);
    end if;
  end loop;
  return v_names;
end;
$$;

-- New member sessions choose a unique display name. The unique index makes
-- concurrent claims safe, including the three suggested names from the UI.
create or replace function public.claim_display_name(p_display_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := regexp_replace(btrim(coalesce(p_display_name, '')), '\s+', ' ', 'g');
begin
  if auth.uid() is null then
    raise exception 'Sign in before choosing a name';
  end if;
  if char_length(v_name) < 3 or char_length(v_name) > 24 or v_name !~ '^[[:alnum:]_ -]+$' then
    return false;
  end if;
  insert into public.profiles (id, display_name)
  values (auth.uid(), v_name)
  on conflict (id) do update set display_name = excluded.display_name, updated_at = now();
  return true;
exception when unique_violation then
  return false;
end;
$$;

-- Create a public or private topic room. Private rooms receive a hashed invite
-- that can be shared for seven days and used up to 50 times.
create or replace function public.create_room(
  p_name text,
  p_description text default '',
  p_topic text default 'Anime',
  p_visibility text default 'public'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_slug text;
  v_invite text;
  v_name text := btrim(coalesce(p_name, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_topic text := btrim(coalesce(p_topic, ''));
begin
  if auth.uid() is null or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'Choose your club name first';
  end if;
  if char_length(v_name) < 3 or char_length(v_name) > 48 then
    raise exception 'Room names must be between 3 and 48 characters';
  end if;
  if char_length(v_topic) < 2 or char_length(v_topic) > 48 then
    raise exception 'Topics must be between 2 and 48 characters';
  end if;
  if p_visibility not in ('public', 'private') then
    raise exception 'Choose public or private';
  end if;
  if (select count(*) from public.rooms r where r.created_by = auth.uid()) >= 5 then
    raise exception 'A club member can host up to five rooms';
  end if;

  v_slug := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  v_slug := coalesce(nullif(v_slug, ''), 'club-room') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  insert into public.rooms (slug, name, description, topic, visibility, created_by)
  values (v_slug, v_name, left(v_description, 180), v_topic, p_visibility, auth.uid())
  returning id into v_id;
  insert into public.room_members (room_id, user_id, role) values (v_id, auth.uid(), 'owner');

  if p_visibility = 'private' then
    v_invite := lower(encode(extensions.gen_random_bytes(12), 'hex'));
    insert into public.room_invites (room_id, token_hash, created_by)
    values (v_id, encode(extensions.digest(v_invite, 'sha256'), 'hex'), auth.uid());
  end if;

  return jsonb_build_object('id', v_id, 'slug', v_slug, 'invite_code', v_invite);
end;
$$;

create or replace function public.join_public_room(p_room_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'Choose your club name first';
  end if;
  if not exists (select 1 from public.rooms r where r.id = p_room_id and r.visibility = 'public') then
    raise exception 'That room is not open';
  end if;
  insert into public.room_members (room_id, user_id, role)
  values (p_room_id, auth.uid(), 'member') on conflict do nothing;
  return p_room_id;
end;
$$;

create or replace function public.join_private_room(p_invite_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.room_invites%rowtype;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'Choose your club name first';
  end if;
  select * into v_invite
  from public.room_invites ri
  where ri.token_hash = encode(extensions.digest(btrim(coalesce(p_invite_code, '')), 'sha256'), 'hex')
    and ri.revoked_at is null
    and ri.expires_at > now()
    and ri.use_count < ri.max_uses
  for update;
  if not found then raise exception 'Invite expired or invalid'; end if;

  update public.room_invites set use_count = use_count + 1 where id = v_invite.id;
  insert into public.room_members (room_id, user_id, role)
  values (v_invite.room_id, auth.uid(), 'member') on conflict do nothing;
  return v_invite.room_id;
end;
$$;

create or replace function public.create_room_invite(p_room_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite text;
begin
  if auth.uid() is null or not exists (
    select 1 from public.room_members rm
    where rm.room_id = p_room_id and rm.user_id = auth.uid()
  ) then
    raise exception 'Join this group before sharing an invite';
  end if;
  if not exists (select 1 from public.rooms r where r.id = p_room_id and r.visibility = 'private') then
    raise exception 'Invites are only used for private rooms';
  end if;
  v_invite := lower(encode(extensions.gen_random_bytes(12), 'hex'));
  insert into public.room_invites (room_id, token_hash, created_by)
  values (p_room_id, encode(extensions.digest(v_invite, 'sha256'), 'hex'), auth.uid());
  return v_invite;
end;
$$;

-- Database-backed message delivery. The advisory lock makes the per-user
-- two-second send throttle safe when two tabs post at nearly the same time.
drop function if exists public.send_message(uuid, text, boolean);
create or replace function public.send_message(
  p_room_id uuid,
  p_body text,
  p_is_spoiler boolean default false,
  p_media_path text default null,
  p_media_kind text default null
)
returns setof public.messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_body text := btrim(coalesce(p_body, ''));
  v_media_kind text := nullif(p_media_kind, '');
  v_message public.messages%rowtype;
begin
  if v_user is null then raise exception 'Sign in before chatting'; end if;
  if char_length(v_body) > 500 or (char_length(v_body) < 1 and p_media_path is null) then raise exception 'Write a message or attach an image'; end if;
  if (p_media_path is null and v_media_kind is not null)
    or (p_media_path is not null and v_media_kind not in ('image', 'gif')) then
    raise exception 'That attachment is not supported';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if exists (
    select 1 from public.messages m
    where m.user_id = v_user and m.created_at > now() - interval '2 seconds'
  ) then
    raise exception 'Rate limit: slow down for a moment';
  end if;
  if not exists (
    select 1 from public.rooms r
    where r.id = p_room_id and (
      r.visibility = 'public'
      or exists (select 1 from public.room_members rm where rm.room_id = r.id and rm.user_id = v_user)
    )
  ) then raise exception 'You do not have access to this room'; end if;
  if exists (select 1 from public.room_bans b where b.room_id = p_room_id and b.user_id = v_user) then
    raise exception 'You cannot send messages in this room';
  end if;
  select p.display_name into v_name from public.profiles p where p.id = v_user;
  if v_name is null then raise exception 'Choose your club name first'; end if;

  if p_media_path is not null and (
    split_part(p_media_path, '/', 1) <> p_room_id::text
    or split_part(p_media_path, '/', 2) <> v_user::text
    or split_part(p_media_path, '/', 3) = ''
    or not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'chat-media' and o.name = p_media_path
        and ((v_media_kind = 'gif' and o.metadata->>'mimetype' = 'image/gif')
          or (v_media_kind = 'image' and o.metadata->>'mimetype' in ('image/png', 'image/jpeg', 'image/webp')))
    )
  ) then raise exception 'That attachment could not be verified'; end if;

  insert into public.messages (room_id, user_id, display_name, body, is_spoiler, media_path, media_kind)
  values (p_room_id, v_user, v_name, v_body, coalesce(p_is_spoiler, false), p_media_path, v_media_kind)
  returning * into v_message;
  return next v_message;
end;
$$;

create or replace function public.queue_expired_chat_media()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.media_path is not null then
    insert into public.expired_chat_media (object_path) values (old.media_path) on conflict do nothing;
  end if;
  return old;
end;
$$;

drop trigger if exists messages_queue_expired_chat_media on public.messages;
create trigger messages_queue_expired_chat_media
  after delete on public.messages
  for each row execute function public.queue_expired_chat_media();

create or replace function public.toggle_message_reaction(p_message_id uuid, p_emoji text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_reactions jsonb;
  v_count integer;
begin
  if v_user is null then raise exception 'Sign in before reacting'; end if;
  if p_emoji not in ('❤️', '😂', '😭', '😳', '😍', '😎', '✨', '🔥', '🙌', '🌸', '⭐', '🍜', '🐱', '🦊', '🤝', '👀', '💜', '☁️', '⚡', '🌙', '🍵', '💎') then
    raise exception 'That reaction is not supported';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_message_id::text || ':' || v_user::text, 0));
  select m.reactions into v_reactions
  from public.messages m join public.rooms r on r.id = m.room_id
  where m.id = p_message_id and m.created_at > now() - interval '12 hours'
    and (r.visibility = 'public' or exists (
      select 1 from public.room_members rm where rm.room_id = r.id and rm.user_id = v_user
    ))
  for update of m;
  if not found then raise exception 'That message has expired or is not available'; end if;

  if exists (select 1 from public.message_reactions mr where mr.message_id = p_message_id and mr.user_id = v_user and mr.emoji = p_emoji) then
    delete from public.message_reactions mr where mr.message_id = p_message_id and mr.user_id = v_user and mr.emoji = p_emoji;
  else
    insert into public.message_reactions (message_id, user_id, emoji)
    values (p_message_id, v_user, p_emoji) on conflict do nothing;
  end if;
  select count(*)::integer into v_count from public.message_reactions mr where mr.message_id = p_message_id and mr.emoji = p_emoji;
  if v_count > 0 then v_reactions := jsonb_set(coalesce(v_reactions, '{}'::jsonb), array[p_emoji], to_jsonb(v_count), true);
  else v_reactions := coalesce(v_reactions, '{}'::jsonb) - p_emoji;
  end if;
  update public.messages set reactions = v_reactions where id = p_message_id;
  return v_reactions;
end;
$$;

create or replace function public.report_message(p_message_id uuid, p_reason text default 'Community report')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in before reporting a message'; end if;
  if not exists (select 1 from public.messages m where m.id = p_message_id and m.created_at > now() - interval '12 hours') then
    raise exception 'That message has expired';
  end if;
  insert into public.message_reports (message_id, reporter_id, reason)
  values (p_message_id, auth.uid(), left(coalesce(nullif(btrim(p_reason), ''), 'Community report'), 120))
  on conflict (message_id, reporter_id) do nothing;
  return true;
end;
$$;

-- Chat content stays in one table so the 12-hour deletion rule covers both
-- history and live updates without a second retained broadcast copy.
drop trigger if exists messages_broadcast_insert on public.messages;
drop function if exists public.broadcast_room_message();
drop policy if exists "room members receive their room broadcasts" on realtime.messages;

drop policy if exists "room participants can read presence" on realtime.messages;
create policy "room participants can read presence"
  on realtime.messages for select to authenticated
  using (
    extension = 'presence'
    and exists (
      select 1 from public.rooms r
      where realtime.topic() = 'presence:room:' || r.id::text
        and (
          r.visibility = 'public'
          or exists (
            select 1 from public.room_members rm
            where rm.room_id = r.id and rm.user_id = (select auth.uid())
          )
        )
    )
  );

drop policy if exists "room participants can publish presence" on realtime.messages;
create policy "room participants can publish presence"
  on realtime.messages for insert to authenticated
  with check (
    extension = 'presence'
    and exists (
      select 1 from public.rooms r
      where realtime.topic() = 'presence:room:' || r.id::text
        and (
          r.visibility = 'public'
          or exists (
            select 1 from public.room_members rm
            where rm.room_id = r.id and rm.user_id = (select auth.uid())
          )
        )
    )
  );

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then
  null;
end;
$$;

grant select on public.profiles, public.rooms, public.room_members, public.messages to authenticated;
grant execute on function public.suggest_display_names() to authenticated;
grant execute on function public.claim_display_name(text) to authenticated;
grant execute on function public.create_room(text, text, text, text) to authenticated;
grant execute on function public.join_public_room(uuid) to authenticated;
grant execute on function public.join_private_room(text) to authenticated;
grant execute on function public.create_room_invite(uuid) to authenticated;
grant execute on function public.send_message(uuid, text, boolean, text, text) to authenticated;
grant execute on function public.toggle_message_reaction(uuid, text) to authenticated;
grant execute on function public.report_message(uuid, text) to authenticated;

insert into public.rooms (slug, name, description, topic, visibility)
values
  ('global', 'Global chat', 'All anime. All eras. Come as you are.', 'Everything anime', 'public')
on conflict (slug) do nothing;

-- Read policy hides expired rows immediately. This sweep physically removes
-- them within one minute of their 12-hour expiration timestamp.
select cron.unschedule(jobid) from cron.job where jobname = 'usaa-purge-expired-chat-messages';
select cron.schedule(
  'usaa-purge-expired-chat-messages',
  '* * * * *',
  $$delete from public.messages where created_at <= now() - interval '12 hours'$$
);
