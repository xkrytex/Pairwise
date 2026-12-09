-- Expand wallets.kind non-destructively to support holding wallets for irregular-income members.
do $$
declare
  v_constraint_name text;
begin
  for v_constraint_name in
    select c.conname
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any(c.conkey)
    where c.conrelid = 'public.wallets'::regclass
      and c.contype = 'c'
      and a.attname = 'kind'
      and pg_get_constraintdef(c.oid) ~ '\mkind\M'
  loop
    execute format('alter table public.wallets drop constraint %I', v_constraint_name);
  end loop;
end $$;

alter table public.wallets
  add constraint wallets_kind_check
  check (kind in (
    'cash', 'bank', 'ewallet', 'credit_card', 'paylater',
    'investment', 'gold', 'receivable', 'debt', 'arisan', 'holding'
  )) not valid;

alter table public.wallets
  validate constraint wallets_kind_check;

-- Add member income profile columns with safe defaults for existing household rows.
alter table public.household_members
  add column income_kind text not null default 'fixed'
    check (income_kind in ('fixed', 'irregular')),
  add column monthly_allowance bigint;

alter table public.household_members
  add constraint household_members_income_allowance_check
  check (
    (income_kind = 'fixed' and monthly_allowance is null)
    or (
      income_kind = 'irregular'
      and monthly_allowance is not null
      and monthly_allowance > 0
    )
  ) not valid;

alter table public.household_members
  validate constraint household_members_income_allowance_check;

create or replace function public.set_member_income(
  p_household_id uuid,
  p_user_id uuid,
  p_income_kind text,
  p_monthly_allowance bigint
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_id uuid := auth.uid();
  v_allowance bigint;
begin
  if v_caller_id is null then
    raise exception 'UNAUTHENTICATED' using errcode = '42501';
  end if;

  if not (
    coalesce(public.is_admin(p_household_id), false)
    or (
      p_user_id is not null
      and v_caller_id = p_user_id
      and coalesce(public.is_member(p_household_id), false)
    )
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = p_user_id
  ) then
    raise exception 'NOT_IN_HOUSEHOLD' using errcode = '42501';
  end if;

  if p_income_kind is null or p_income_kind not in ('fixed', 'irregular') then
    raise exception 'INVALID_INCOME_KIND' using errcode = '22023';
  end if;

  if p_income_kind = 'irregular' then
    if p_monthly_allowance is null or p_monthly_allowance <= 0 then
      raise exception 'INVALID_ALLOWANCE' using errcode = 'P0001';
    end if;
    v_allowance := p_monthly_allowance;
  else
    v_allowance := null;
  end if;

  update public.household_members
  set income_kind = p_income_kind,
      monthly_allowance = v_allowance
  where household_id = p_household_id
    and user_id = p_user_id;
end;
$$;

revoke all on function public.set_member_income(uuid, uuid, text, bigint) from public, anon;
grant execute on function public.set_member_income(uuid, uuid, text, bigint) to authenticated;
