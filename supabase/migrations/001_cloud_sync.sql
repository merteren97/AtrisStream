-- AtrisStream Cloud Sync Schema & RPCs (Supabase / PostgreSQL)
-- Run this entire script once in Supabase Dashboard -> SQL Editor -> New query.

create extension if not exists pgcrypto;

-- 1. Watch Progress (Continue Watching + Watch History)
create table if not exists public.watch_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  key_id text not null,
  media_id text not null,
  source_id text not null,
  type text not null,
  title text not null,
  poster_url text,
  season_number integer,
  episode_number integer,
  position_ms bigint not null default 0,
  duration_ms bigint not null default 0,
  is_completed boolean not null default false,
  canonical_id text,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, key_id)
);
create index if not exists idx_watch_progress_user_updated
  on public.watch_progress (user_id, updated_at);

-- 2. Watchlist
create table if not exists public.watchlist (
  user_id uuid not null references auth.users(id) on delete cascade,
  key_id text not null,
  media_id text not null,
  source_id text not null,
  type text not null,
  title text not null,
  poster_url text,
  year integer,
  rating double precision,
  canonical_id text,
  external_ids_json text,
  added_at bigint not null,
  last_checked_at bigint,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, key_id)
);
create index if not exists idx_watchlist_user_updated
  on public.watchlist (user_id, updated_at);

-- 3. Installed Sources (user-installed plugins & enabled/disabled state)
create table if not exists public.installed_sources (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  version text not null,
  base_url text not null,
  manifest_url text,
  driver_type text not null,
  enabled boolean not null default true,
  supported_types_json text not null default '[]',
  languages_json text not null default '[]',
  repo_url text,
  sha256 text,
  status text,
  playback_mode text,
  added_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, id)
);
create index if not exists idx_installed_sources_user_updated
  on public.installed_sources (user_id, updated_at);

-- 4. Source Repositories
create table if not exists public.source_repositories (
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  name text not null,
  description text,
  homepage text,
  version text,
  added_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, url)
);
create index if not exists idx_source_repositories_user_updated
  on public.source_repositories (user_id, updated_at);

-- 5. Canonical Media & Cross-Source Links
create table if not exists public.canonical_media (
  user_id uuid not null references auth.users(id) on delete cascade,
  canonical_id text not null,
  type text not null,
  title text not null,
  poster_url text,
  year integer,
  external_ids_json text,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, canonical_id)
);
create index if not exists idx_canonical_media_user_updated
  on public.canonical_media (user_id, updated_at);

create table if not exists public.media_source_links (
  user_id uuid not null references auth.users(id) on delete cascade,
  source_id text not null,
  media_id text not null,
  canonical_id text not null,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, source_id, media_id)
);
create index if not exists idx_media_source_links_user_updated
  on public.media_source_links (user_id, updated_at);

-- 6. Syncable User Preferences (excludes device-local hardware/player engine settings)
create table if not exists public.user_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  prefs_json jsonb not null default '{}'::jsonb,
  updated_at bigint not null,
  primary key (user_id)
);

-- 7. TV / webOS QR & 6-Digit Device Login Codes (short-lived, RPC-only)
create table if not exists public.device_login_codes (
  code text primary key,
  device_secret_hash text not null,
  device_name text,
  user_id uuid references auth.users(id) on delete cascade,
  session_payload jsonb,
  status text not null default 'pending' check (status in ('pending', 'approved', 'consumed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes')
);
create index if not exists idx_device_login_codes_expires
  on public.device_login_codes (expires_at);

-- ============================================================
-- Row Level Security (RLS)
-- ============================================================
alter table public.watch_progress enable row level security;
alter table public.watchlist enable row level security;
alter table public.installed_sources enable row level security;
alter table public.source_repositories enable row level security;
alter table public.canonical_media enable row level security;
alter table public.media_source_links enable row level security;
alter table public.user_preferences enable row level security;
alter table public.device_login_codes enable row level security;

-- Drop & recreate policies so script is safely re-runnable
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'watch_progress',
    'watchlist',
    'installed_sources',
    'source_repositories',
    'canonical_media',
    'media_source_links',
    'user_preferences'
  ] loop
    execute format('drop policy if exists "owner_all" on public.%I', tbl);
    execute format(
      'create policy "owner_all" on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      tbl
    );
  end loop;
end $$;

-- No direct table access to device_login_codes; only SECURITY DEFINER RPCs touch it.
revoke all on public.device_login_codes from anon, authenticated;

-- ============================================================
-- RPC 1: Single-request Delta Pull (all tables updated_at > since_ms)
-- ============================================================
create or replace function public.sync_pull_since(since_ms bigint default 0)
returns jsonb
language plpgsql
security invoker
as $$
declare
  uid uuid := auth.uid();
  server_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  return jsonb_build_object(
    'serverTimeMs', server_now,
    'watchProgress', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.watch_progress t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'watchlist', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.watchlist t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'installedSources', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.installed_sources t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'sourceRepositories', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.source_repositories t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'canonicalMedia', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.canonical_media t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'mediaSourceLinks', coalesce((
      select jsonb_agg(to_jsonb(t) - 'user_id')
      from public.media_source_links t
      where t.user_id = uid and t.updated_at > since_ms
    ), '[]'::jsonb),
    'userPreferences', (
      select jsonb_build_object('prefsJson', t.prefs_json, 'updatedAt', t.updated_at)
      from public.user_preferences t
      where t.user_id = uid and t.updated_at > since_ms
      limit 1
    )
  );
end;
$$;

-- ============================================================
-- RPC 2: Atomic Server-Side LWW Batch Push
-- ============================================================
create or replace function public.sync_push_batch(payload jsonb)
returns jsonb
language plpgsql
security invoker
as $$
declare
  uid uuid := auth.uid();
  server_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  item jsonb;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  -- Watch Progress (LWW by updated_at; tie-break prefers is_completed = true)
  for item in select * from jsonb_array_elements(coalesce(payload->'watchProgress', '[]'::jsonb)) loop
    insert into public.watch_progress (
      user_id, key_id, media_id, source_id, type, title, poster_url,
      season_number, episode_number, position_ms, duration_ms,
      is_completed, canonical_id, updated_at, deleted_at
    ) values (
      uid,
      item->>'key_id',
      item->>'media_id',
      item->>'source_id',
      coalesce(item->>'type', 'MOVIE'),
      coalesce(item->>'title', ''),
      item->>'poster_url',
      (item->>'season_number')::integer,
      (item->>'episode_number')::integer,
      coalesce((item->>'position_ms')::bigint, 0),
      coalesce((item->>'duration_ms')::bigint, 0),
      coalesce((item->>'is_completed')::boolean, false),
      item->>'canonical_id',
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, key_id) do update set
      media_id = excluded.media_id,
      source_id = excluded.source_id,
      type = excluded.type,
      title = excluded.title,
      poster_url = excluded.poster_url,
      season_number = excluded.season_number,
      episode_number = excluded.episode_number,
      position_ms = excluded.position_ms,
      duration_ms = excluded.duration_ms,
      is_completed = excluded.is_completed,
      canonical_id = coalesce(excluded.canonical_id, public.watch_progress.canonical_id),
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at > public.watch_progress.updated_at
       or (excluded.updated_at = public.watch_progress.updated_at and excluded.is_completed and not public.watch_progress.is_completed);
  end loop;

  -- Watchlist (LWW by updated_at)
  for item in select * from jsonb_array_elements(coalesce(payload->'watchlist', '[]'::jsonb)) loop
    insert into public.watchlist (
      user_id, key_id, media_id, source_id, type, title, poster_url,
      year, rating, canonical_id, external_ids_json, added_at,
      last_checked_at, updated_at, deleted_at
    ) values (
      uid,
      item->>'key_id',
      item->>'media_id',
      item->>'source_id',
      coalesce(item->>'type', 'MOVIE'),
      coalesce(item->>'title', ''),
      item->>'poster_url',
      (item->>'year')::integer,
      (item->>'rating')::double precision,
      item->>'canonical_id',
      item->>'external_ids_json',
      coalesce((item->>'added_at')::bigint, server_now),
      (item->>'last_checked_at')::bigint,
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, key_id) do update set
      media_id = excluded.media_id,
      source_id = excluded.source_id,
      type = excluded.type,
      title = excluded.title,
      poster_url = excluded.poster_url,
      year = excluded.year,
      rating = excluded.rating,
      canonical_id = coalesce(excluded.canonical_id, public.watchlist.canonical_id),
      external_ids_json = coalesce(excluded.external_ids_json, public.watchlist.external_ids_json),
      added_at = least(public.watchlist.added_at, excluded.added_at),
      last_checked_at = greatest(coalesce(public.watchlist.last_checked_at, 0), coalesce(excluded.last_checked_at, 0)),
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at >= public.watchlist.updated_at;
  end loop;

  -- Installed Sources (LWW by updated_at)
  for item in select * from jsonb_array_elements(coalesce(payload->'installedSources', '[]'::jsonb)) loop
    insert into public.installed_sources (
      user_id, id, name, version, base_url, manifest_url, driver_type,
      enabled, supported_types_json, languages_json, repo_url, sha256,
      status, playback_mode, added_at, updated_at, deleted_at
    ) values (
      uid,
      item->>'id',
      coalesce(item->>'name', item->>'id'),
      coalesce(item->>'version', '1.0.0'),
      coalesce(item->>'base_url', ''),
      item->>'manifest_url',
      coalesce(item->>'driver_type', 'JS_PLUGIN'),
      coalesce((item->>'enabled')::boolean, true),
      coalesce(item->>'supported_types_json', '[]'),
      coalesce(item->>'languages_json', '[]'),
      item->>'repo_url',
      item->>'sha256',
      item->>'status',
      item->>'playback_mode',
      coalesce((item->>'added_at')::bigint, server_now),
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, id) do update set
      name = excluded.name,
      version = excluded.version,
      base_url = excluded.base_url,
      manifest_url = excluded.manifest_url,
      driver_type = excluded.driver_type,
      enabled = excluded.enabled,
      supported_types_json = excluded.supported_types_json,
      languages_json = excluded.languages_json,
      repo_url = excluded.repo_url,
      sha256 = excluded.sha256,
      status = excluded.status,
      playback_mode = excluded.playback_mode,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at >= public.installed_sources.updated_at;
  end loop;

  -- Source Repositories (LWW by updated_at)
  for item in select * from jsonb_array_elements(coalesce(payload->'sourceRepositories', '[]'::jsonb)) loop
    insert into public.source_repositories (
      user_id, url, name, description, homepage, version, added_at, updated_at, deleted_at
    ) values (
      uid,
      item->>'url',
      coalesce(item->>'name', item->>'url'),
      item->>'description',
      item->>'homepage',
      item->>'version',
      coalesce((item->>'added_at')::bigint, server_now),
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, url) do update set
      name = excluded.name,
      description = excluded.description,
      homepage = excluded.homepage,
      version = excluded.version,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at >= public.source_repositories.updated_at;
  end loop;

  -- Canonical Media (LWW by updated_at)
  for item in select * from jsonb_array_elements(coalesce(payload->'canonicalMedia', '[]'::jsonb)) loop
    insert into public.canonical_media (
      user_id, canonical_id, type, title, poster_url, year, external_ids_json, updated_at, deleted_at
    ) values (
      uid,
      item->>'canonical_id',
      coalesce(item->>'type', 'MOVIE'),
      coalesce(item->>'title', ''),
      item->>'poster_url',
      (item->>'year')::integer,
      item->>'external_ids_json',
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, canonical_id) do update set
      type = excluded.type,
      title = excluded.title,
      poster_url = coalesce(excluded.poster_url, public.canonical_media.poster_url),
      year = coalesce(excluded.year, public.canonical_media.year),
      external_ids_json = coalesce(excluded.external_ids_json, public.canonical_media.external_ids_json),
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at >= public.canonical_media.updated_at;
  end loop;

  -- Media Source Links (LWW by updated_at)
  for item in select * from jsonb_array_elements(coalesce(payload->'mediaSourceLinks', '[]'::jsonb)) loop
    insert into public.media_source_links (
      user_id, source_id, media_id, canonical_id, updated_at, deleted_at
    ) values (
      uid,
      item->>'source_id',
      item->>'media_id',
      item->>'canonical_id',
      coalesce((item->>'updated_at')::bigint, server_now),
      (item->>'deleted_at')::bigint
    )
    on conflict (user_id, source_id, media_id) do update set
      canonical_id = excluded.canonical_id,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where excluded.updated_at >= public.media_source_links.updated_at;
  end loop;

  -- Syncable User Preferences (LWW by updated_at)
  if payload ? 'userPreferences' and jsonb_typeof(payload->'userPreferences') = 'object' then
    insert into public.user_preferences (user_id, prefs_json, updated_at)
    values (
      uid,
      coalesce(payload->'userPreferences'->'prefsJson', '{}'::jsonb),
      coalesce((payload->'userPreferences'->>'updatedAt')::bigint, server_now)
    )
    on conflict (user_id) do update set
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
    where excluded.updated_at >= public.user_preferences.updated_at;
  end if;

  return jsonb_build_object('ok', true, 'serverTimeMs', server_now);
end;
$$;

-- ============================================================
-- RPC 3: TV / webOS 6-Digit Device Login Code Flow
-- ============================================================
create or replace function public.create_device_login_code(
  p_device_secret_hash text,
  p_device_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code text;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  delete from public.device_login_codes where expires_at < now();

  -- Generate 6-char unambiguous uppercase code (e.g. A7K9P2)
  loop
    v_code := upper(substr(replace(encode(extensions.gen_random_bytes(5), 'base64'), '/', 'X'), 1, 6));
    v_code := translate(v_code, '+O0I1L', 'ABCDEF');
    exit when not exists (select 1 from public.device_login_codes where code = v_code);
  end loop;

  insert into public.device_login_codes (code, device_secret_hash, device_name, expires_at)
  values (v_code, p_device_secret_hash, p_device_name, v_expires);

  return jsonb_build_object('code', v_code, 'expiresAt', v_expires);
end;
$$;

create or replace function public.approve_device_login_code(
  p_code text,
  p_session_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  updated_count integer;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  update public.device_login_codes
  set user_id = uid,
      session_payload = p_session_payload,
      status = 'approved'
  where code = upper(trim(p_code))
    and status = 'pending'
    and expires_at > now();

  get diagnostics updated_count = row_count;
  if updated_count = 0 then
    raise exception 'Invalid or expired device code';
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.poll_device_login_code(
  p_code text,
  p_device_secret_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
begin
  select * into rec
  from public.device_login_codes
  where code = upper(trim(p_code))
    and device_secret_hash = p_device_secret_hash
    and expires_at > now();

  if not found then
    return jsonb_build_object('status', 'expired');
  end if;

  if rec.status = 'pending' then
    return jsonb_build_object('status', 'pending');
  end if;

  if rec.status = 'approved' then
    update public.device_login_codes
    set status = 'consumed', session_payload = null
    where code = rec.code;
    return jsonb_build_object('status', 'approved', 'session', rec.session_payload);
  end if;

  return jsonb_build_object('status', 'expired');
end;
$$;

grant select, insert, update, delete on
  public.watch_progress,
  public.watchlist,
  public.installed_sources,
  public.source_repositories,
  public.canonical_media,
  public.media_source_links,
  public.user_preferences
to authenticated;

grant execute on function public.sync_pull_since(bigint) to authenticated;
grant execute on function public.sync_push_batch(jsonb) to authenticated;
grant execute on function public.create_device_login_code(text, text) to anon, authenticated;
grant execute on function public.approve_device_login_code(text, jsonb) to authenticated;
grant execute on function public.poll_device_login_code(text, text) to anon, authenticated;
