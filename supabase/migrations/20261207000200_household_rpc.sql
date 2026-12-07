-- SECURITY DEFINER RPCs are the only client-callable write paths for households and household_members.
create or replace function public.create_household(
  p_name text,
  p_display_name text
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_display_name text := trim(coalesce(p_display_name, ''));
  v_household_id uuid;
begin
  if v_user_id is null then
    raise exception 'UNAUTHENTICATED' using errcode = '42501';
  end if;

  if v_name = '' then
    raise exception 'INVALID_NAME' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.household_members
    where user_id = v_user_id
  ) then
    raise exception 'ALREADY_IN_HOUSEHOLD' using errcode = 'P0001';
  end if;

  insert into public.households (name)
  values (v_name)
  returning id into v_household_id;

  begin
    insert into public.household_members (household_id, user_id, role, display_name)
    values (v_household_id, v_user_id, 'admin', v_display_name);
  exception
    when unique_violation then
      raise exception 'ALREADY_IN_HOUSEHOLD' using errcode = 'P0001';
  end;

  return v_household_id;
end;
$$;

create or replace function public.add_member(
  p_household_id uuid,
  p_email text,
  p_display_name text
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_caller_id uuid := auth.uid();
  v_email text := lower(trim(coalesce(p_email, '')));
  v_display_name text := trim(coalesce(p_display_name, ''));
  v_target_user_id uuid;
begin
  if v_caller_id is null then
    raise exception 'UNAUTHENTICATED' using errcode = '42501';
  end if;

  -- Check admin role before looking up auth.users so non-admins cannot probe emails.
  if not public.is_admin(p_household_id) then
    raise exception 'NOT_ADMIN' using errcode = 'P0001';
  end if;

  if v_email = '' then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0001';
  end if;

  select u.id
  into v_target_user_id
  from auth.users u
  where lower(u.email) = v_email
    and u.deleted_at is null
  order by u.created_at asc
  limit 1;

  if v_target_user_id is null then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.household_members
    where user_id = v_target_user_id
  ) then
    raise exception 'ALREADY_IN_HOUSEHOLD' using errcode = 'P0001';
  end if;

  begin
    insert into public.household_members (household_id, user_id, role, display_name)
    values (p_household_id, v_target_user_id, 'member', v_display_name);
  exception
    when unique_violation then
      raise exception 'ALREADY_IN_HOUSEHOLD' using errcode = 'P0001';
  end;

  return v_target_user_id;
end;
$$;

revoke all on function public.create_household(text, text) from public, anon;
grant execute on function public.create_household(text, text) to authenticated;

revoke all on function public.add_member(uuid, text, text) from public, anon;
grant execute on function public.add_member(uuid, text, text) to authenticated;
