-- ZE VIOWN shared inventory: schema, access policies, realtime and Storage.
-- Run this entire file in Supabase Dashboard > SQL Editor.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  username text not null unique,
  role text not null check (role in ('owner', 'staff')),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint profiles_owner_shape check (
    (role = 'owner' and id = owner_id) or
    (role = 'staff' and id <> owner_id)
  )
);

create index if not exists profiles_owner_id_idx on public.profiles(owner_id);

create table if not exists public.workspace_data (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{"items":[],"orders":[],"expenses":[],"seq":1000,"stock":[],"imports":[]}'::jsonb,
  version bigint not null default 1,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint workspace_data_is_object check (jsonb_typeof(data) = 'object')
);

-- Helper used by RLS. SECURITY DEFINER avoids recursive profile-table policies.
create or replace function public.current_owner_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.owner_id from public.profiles p where p.id = auth.uid()
$$;

revoke all on function public.current_owner_id() from public, anon;
grant execute on function public.current_owner_id() to authenticated;

create or replace function public.current_user_is_owner()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner')
$$;
revoke all on function public.current_user_is_owner() from public, anon;
grant execute on function public.current_user_is_owner() to authenticated;

alter table public.profiles enable row level security;
alter table public.workspace_data enable row level security;

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
revoke insert, update, delete on public.profiles from authenticated;

drop policy if exists "workspace members can view profiles" on public.profiles;
create policy "workspace members can view profiles"
on public.profiles for select to authenticated
using (owner_id = (select public.current_owner_id()));

revoke all on public.workspace_data from anon, authenticated;
grant select on public.workspace_data to authenticated;
drop policy if exists "workspace members can read shared data" on public.workspace_data;
create policy "workspace members can read shared data"
on public.workspace_data for select to authenticated
using (owner_id = (select public.current_owner_id()));

-- All writes pass through this version-checked RPC. It prevents a stale browser tab
-- from silently overwriting a newer shared inventory snapshot.
create or replace function public.save_workspace_data(p_data jsonb, p_expected_version bigint)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid;
  v_role text;
  v_current_version bigint;
  v_old_data jsonb;
  v_old_item jsonb;
  v_new_item jsonb;
  v_count integer;
  v_i integer;
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'INVALID_DATA';
  end if;

  select p.owner_id, p.role into v_owner_id, v_role
  from public.profiles p where p.id = auth.uid();
  if v_owner_id is null then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  select w.version, w.data into v_current_version, v_old_data
  from public.workspace_data w
  where w.owner_id = v_owner_id
  for update;

  if not found then
    if v_role <> 'owner' or coalesce(p_expected_version, -1) <> 0 then
      raise exception 'WORKSPACE_NOT_INITIALIZED';
    end if;
    insert into public.workspace_data(owner_id, data, version, updated_by, updated_at)
    values (v_owner_id, p_data, 1, auth.uid(), now());
    return 1;
  end if;

  if v_current_version <> p_expected_version then
    raise exception 'VERSION_CONFLICT';
  end if;

  -- Staff can record sales, but cannot rewrite product details, expenses,
  -- import history, stock codes, or other owner-only information.
  if v_role = 'staff' then
    if p_data->'expenses' is distinct from v_old_data->'expenses'
       or p_data->'imports' is distinct from v_old_data->'imports'
       or p_data->'seq' is distinct from v_old_data->'seq'
       or jsonb_array_length(coalesce(p_data->'items', '[]'::jsonb)) <> jsonb_array_length(coalesce(v_old_data->'items', '[]'::jsonb)) then
      raise exception 'STAFF_PERMISSION_DENIED';
    end if;

    for v_old_item in select value from jsonb_array_elements(coalesce(v_old_data->'items', '[]'::jsonb)) loop
      select value into v_new_item
      from jsonb_array_elements(coalesce(p_data->'items', '[]'::jsonb))
      where value->>'id' = v_old_item->>'id';
      if v_new_item is null
         or (v_new_item - 'qty' - 'sold') <> (v_old_item - 'qty' - 'sold')
         or coalesce((v_new_item->>'qty')::numeric, 0) > coalesce((v_old_item->>'qty')::numeric, 0)
         or coalesce((v_new_item->>'sold')::numeric, 0) < coalesce((v_old_item->>'sold')::numeric, 0)
         or (coalesce((v_new_item->>'qty')::numeric, 0) + coalesce((v_new_item->>'sold')::numeric, 0))
            <> (coalesce((v_old_item->>'qty')::numeric, 0) + coalesce((v_old_item->>'sold')::numeric, 0)) then
        raise exception 'STAFF_PERMISSION_DENIED';
      end if;
    end loop;

    v_count := jsonb_array_length(coalesce(v_old_data->'orders', '[]'::jsonb));
    if jsonb_array_length(coalesce(p_data->'orders', '[]'::jsonb)) < v_count then
      raise exception 'STAFF_PERMISSION_DENIED';
    end if;
    if v_count > 0 then
      for v_i in 0..(v_count - 1) loop
        if (p_data->'orders'->v_i) is distinct from (v_old_data->'orders'->v_i) then
          raise exception 'STAFF_PERMISSION_DENIED';
        end if;
      end loop;
    end if;

    v_count := jsonb_array_length(coalesce(v_old_data->'stock', '[]'::jsonb));
    if jsonb_array_length(coalesce(p_data->'stock', '[]'::jsonb)) < v_count then
      raise exception 'STAFF_PERMISSION_DENIED';
    end if;
    if v_count > 0 then
      for v_i in 0..(v_count - 1) loop
        if (p_data->'stock'->v_i) is distinct from (v_old_data->'stock'->v_i) then
          raise exception 'STAFF_PERMISSION_DENIED';
        end if;
      end loop;
    end if;
  end if;

  update public.workspace_data
  set data = p_data,
      version = v_current_version + 1,
      updated_by = auth.uid(),
      updated_at = now()
  where owner_id = v_owner_id;

  return v_current_version + 1;
end;
$$;

revoke all on function public.save_workspace_data(jsonb, bigint) from public, anon;
grant execute on function public.save_workspace_data(jsonb, bigint) to authenticated;

-- Private product-photo bucket. Object paths must start with the workspace owner UUID.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('item-photos', 'item-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 10485760,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "workspace members read item photos" on storage.objects;
create policy "workspace members read item photos"
on storage.objects for select to authenticated
using (bucket_id = 'item-photos' and (storage.foldername(name))[1] = (select public.current_owner_id())::text);

drop policy if exists "workspace members upload item photos" on storage.objects;
create policy "workspace members upload item photos"
on storage.objects for insert to authenticated
with check (bucket_id = 'item-photos' and (storage.foldername(name))[1] = (select public.current_owner_id())::text and (select public.current_user_is_owner()));

drop policy if exists "workspace members update item photos" on storage.objects;
create policy "workspace members update item photos"
on storage.objects for update to authenticated
using (bucket_id = 'item-photos' and (storage.foldername(name))[1] = (select public.current_owner_id())::text)
with check (bucket_id = 'item-photos' and (storage.foldername(name))[1] = (select public.current_owner_id())::text and (select public.current_user_is_owner()));

drop policy if exists "workspace members delete item photos" on storage.objects;
create policy "workspace members delete item photos"
on storage.objects for delete to authenticated
using (bucket_id = 'item-photos' and (storage.foldername(name))[1] = (select public.current_owner_id())::text and (select public.current_user_is_owner()));

-- Enable Realtime updates for shared workspace data (safe to re-run).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'workspace_data'
  ) then
    alter publication supabase_realtime add table public.workspace_data;
  end if;
exception when undefined_object then
  raise notice 'supabase_realtime publication not found; enable Realtime for workspace_data in the Dashboard.';
end $$;
