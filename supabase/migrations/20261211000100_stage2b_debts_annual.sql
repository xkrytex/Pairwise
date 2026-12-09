-- Stage 2b: debts, annual goals, loan details on recurring_rules, and member removal.

-- 1. Expand goals.kind to include 'annual' (requires target_amount and deadline).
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
    where c.conrelid = 'public.goals'::regclass
      and c.contype = 'c'
      and a.attname = 'kind'
  loop
    execute format('alter table public.goals drop constraint %I', v_constraint_name);
  end loop;
end $$;

alter table public.goals
  add constraint goals_kind_check
  check (kind in ('emergency', 'regular', 'annual')) not valid;

alter table public.goals
  validate constraint goals_kind_check;

alter table public.goals
  add constraint goals_kind_target_check
  check (
    (kind = 'emergency' and target_months is not null)
    or (kind = 'regular' and target_amount is not null)
    or (kind = 'annual' and target_amount is not null and deadline is not null)
  ) not valid;

alter table public.goals
  validate constraint goals_kind_target_check;

-- 2. Optional loan details on recurring_rules for installment interest and payoff plans.
alter table public.recurring_rules
  add column loan_principal bigint,
  add column loan_total_count int;

alter table public.recurring_rules
  add constraint recurring_rules_loan_principal_check
  check (loan_principal is null or loan_principal > 0) not valid;

alter table public.recurring_rules
  validate constraint recurring_rules_loan_principal_check;

alter table public.recurring_rules
  add constraint recurring_rules_loan_total_count_check
  check (loan_total_count is null or loan_total_count between 1 and 600) not valid;

alter table public.recurring_rules
  validate constraint recurring_rules_loan_total_count_check;

alter table public.recurring_rules
  add constraint recurring_rules_loan_pair_check
  check (
    (loan_principal is null and loan_total_count is null)
    or (
      loan_principal is not null
      and loan_total_count is not null
      and remaining_count is not null
      and loan_total_count >= remaining_count
    )
  ) not valid;

alter table public.recurring_rules
  validate constraint recurring_rules_loan_pair_check;

-- 3. Synced debts table (balances are derived from adjustment transactions carrying debt_id).
create table public.debts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  name text not null check (char_length(trim(name)) between 1 and 60 and char_length(name) <= 60),
  direction text not null check (direction in ('owe', 'lent')),
  promise text check (promise is null or char_length(promise) <= 60),
  sort_order int not null default 0,
  unique (household_id, id)
);

create index debts_household_server_seq_idx
  on public.debts (household_id, server_seq);

-- 4. Link debt adjustment transactions via household-scoped composite FK.
alter table public.transactions
  add column debt_id uuid;

alter table public.transactions
  add constraint transactions_household_debt_fkey
    foreign key (household_id, debt_id)
    references public.debts(household_id, id) deferrable initially deferred;

create index transactions_household_debt_idx
  on public.transactions (household_id, debt_id) where debt_id is not null;

alter table public.transactions
  add constraint transactions_debt_kind_check
  check (debt_id is null or kind = 'adjustment') not valid;

alter table public.transactions
  validate constraint transactions_debt_kind_check;

-- 5. Member soft-removal on household_members and RLS helpers.
alter table public.household_members
  add column removed_at timestamptz;

create or replace function public.is_member(h uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.household_members
    where household_id = h
      and user_id = auth.uid()
      and removed_at is null
  );
$$;

create or replace function public.is_admin(h uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.household_members
    where household_id = h
      and user_id = auth.uid()
      and role = 'admin'
      and removed_at is null
  );
$$;

revoke all on function public.is_member(uuid) from public, anon;
grant execute on function public.is_member(uuid) to authenticated, service_role;

revoke all on function public.is_admin(uuid) from public, anon;
grant execute on function public.is_admin(uuid) to authenticated, service_role;

-- Allow a removed member to read their own membership row only, so the client can show the removal notice and sign out.
create policy household_members_select_self
  on public.household_members for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.remove_member(
  p_household_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_admin_count int;
begin
  if p_household_id is null or p_user_id is null then
    raise exception 'NOT_IN_HOUSEHOLD' using errcode = 'P0001';
  end if;

  -- Serialize membership mutations per household to prevent removing the last two admins concurrently.
  perform pg_advisory_xact_lock(hashtext(p_household_id::text));

  select hm.role
  into v_role
  from public.household_members hm
  where hm.household_id = p_household_id
    and hm.user_id = p_user_id
    and hm.removed_at is null;

  if v_role is null then
    raise exception 'NOT_IN_HOUSEHOLD' using errcode = 'P0001';
  end if;

  if v_role = 'admin' then
    select count(*)::int
    into v_admin_count
    from public.household_members hm
    where hm.household_id = p_household_id
      and hm.role = 'admin'
      and hm.removed_at is null;

    if v_admin_count <= 1 then
      raise exception 'LAST_ADMIN' using errcode = 'P0001';
    end if;
  end if;

  update public.household_members
  set removed_at = now()
  where household_id = p_household_id
    and user_id = p_user_id
    and removed_at is null;
end;
$$;

revoke all on function public.remove_member(uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_member(uuid, uuid) to service_role;

-- Expand audit_log_action_check non-destructively to record member_removed events.
alter table public.audit_log
  drop constraint if exists audit_log_action_check;

alter table public.audit_log
  add constraint audit_log_action_check
  check (action in (
    'insert', 'update', 'rejected', 'member_added', 'password_reset', 'member_removed'
  )) not valid;

alter table public.audit_log
  validate constraint audit_log_action_check;

-- 6. Extend sync_before_write with debts.sort_order defaults and transactions.debt_id preservation.
-- Note: recurring_rules.loan_principal and loan_total_count are intentionally NOT coalesced so users can clear them.
create or replace function public.sync_before_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.server_seq := nextval('public.sync_seq');
  new.updated_by := auth.uid();

  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    if tg_table_name = 'wallets' then
      new.currency := coalesce(new.currency, 'IDR');
      new.opening_balance := coalesce(new.opening_balance, 0);
      new.sort_order := coalesce(new.sort_order, 0);
    elsif tg_table_name = 'categories' then
      new.sort_order := coalesce(new.sort_order, 0);
    elsif tg_table_name = 'transactions' then
      new.tags := coalesce(new.tags, '{}'::text[]);
    elsif tg_table_name = 'goals' then
      new.monthly_contribution := coalesce(new.monthly_contribution, 0);
      new.opening_amount := coalesce(new.opening_amount, 0);
      new.sort_order := coalesce(new.sort_order, 0);
    elsif tg_table_name = 'recurring_rules' then
      new.is_subscription := coalesce(new.is_subscription, false);
      new.sort_order := coalesce(new.sort_order, 0);
    elsif tg_table_name = 'debts' then
      new.sort_order := coalesce(new.sort_order, 0);
    elsif tg_table_name = 'period_closes' then
      new.leftover_moved := coalesce(new.leftover_moved, 0);
    end if;
  elsif tg_op = 'UPDATE' then
    if tg_table_name = 'wallets' then
      new.currency := coalesce(new.currency, old.currency, 'IDR');
      new.opening_balance := coalesce(new.opening_balance, old.opening_balance, 0);
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'categories' then
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'transactions' then
      new.tags := coalesce(new.tags, old.tags, '{}'::text[]);
      new.goal_id := coalesce(new.goal_id, old.goal_id);
      new.rule_id := coalesce(new.rule_id, old.rule_id);
      new.debt_id := coalesce(new.debt_id, old.debt_id);
    elsif tg_table_name = 'goals' then
      new.monthly_contribution := coalesce(new.monthly_contribution, old.monthly_contribution, 0);
      new.opening_amount := coalesce(new.opening_amount, old.opening_amount, 0);
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'recurring_rules' then
      new.is_subscription := coalesce(new.is_subscription, old.is_subscription, false);
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'debts' then
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'period_closes' then
      new.leftover_moved := coalesce(new.leftover_moved, old.leftover_moved, 0);
    end if;
  end if;

  return new;
end;
$$;

-- 7. Extend apply_changes allowed table list with debts and require active membership (removed_at is null).
create or replace function public.apply_changes(
  p_table text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_household_id uuid;
  v_set_clause text;
  v_applied_ids uuid[];
  v_rejected_ids uuid[];
  v_applied_json jsonb;
  v_rejected_json jsonb;
begin
  if p_table is null or p_table not in (
    'wallets', 'categories', 'goals', 'recurring_rules', 'debts', 'transactions', 'budgets', 'period_closes'
  ) then
    raise exception 'UNKNOWN_TABLE' using errcode = 'P0001';
  end if;

  select hm.household_id
  into v_household_id
  from public.household_members hm
  where hm.user_id = auth.uid()
    and hm.removed_at is null;

  if v_household_id is null then
    raise exception 'NOT_MEMBER' using errcode = 'P0001';
  end if;

  -- Serialize household writes so committed server_seq order matches incremental pull cursors.
  perform pg_advisory_xact_lock(hashtext(v_household_id::text));

  if p_rows is null then
    return jsonb_build_object('applied', '[]'::jsonb, 'rejected', '[]'::jsonb);
  end if;

  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'INVALID_ROWS' using errcode = '22023';
  end if;

  if jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('applied', '[]'::jsonb, 'rejected', '[]'::jsonb);
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_rows) as elem
    where elem->>'hlc' is null
       or elem->>'hlc' !~ '^[0-9]{15}-[0-9]{5}-[0-9a-f]{32}$'
  ) then
    raise exception 'INVALID_HLC' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_rows) as elem
    where left(elem->>'hlc', 15)::bigint > floor(extract(epoch from now()) * 1000)::bigint + 3600000
  ) then
    raise exception 'CLOCK_AHEAD' using errcode = 'P0001';
  end if;

  select string_agg(
    format('%I = excluded.%I', c.column_name, c.column_name),
    ', ' order by c.ordinal_position
  )
  into v_set_clause
  from information_schema.columns c
  where c.table_schema = 'public'
    and c.table_name = p_table
    and c.column_name not in ('id', 'server_seq', 'created_at');

  if v_set_clause is null then
    raise exception 'UNKNOWN_TABLE' using errcode = 'P0001';
  end if;

  execute format(
    'with upserted as (
       insert into public.%I
       select * from jsonb_populate_recordset(null::public.%I, $1)
       on conflict (id) do update
       set %s
       where public.%I.hlc < excluded.hlc
       returning id
     )
     select coalesce(array_agg(id), ''{}''::uuid[])
     from upserted',
    p_table, p_table, v_set_clause, p_table
  )
  into v_applied_ids
  using p_rows;

  select
    coalesce(
      jsonb_agg(((r.e->>'id')::uuid)::text order by r.ord)
        filter (where coalesce((r.e->>'id')::uuid = any(v_applied_ids), false)),
      '[]'::jsonb
    ),
    coalesce(
      jsonb_agg(((r.e->>'id')::uuid)::text order by r.ord)
        filter (where not coalesce((r.e->>'id')::uuid = any(v_applied_ids), false)),
      '[]'::jsonb
    ),
    coalesce(
      array_agg((r.e->>'id')::uuid order by r.ord)
        filter (where not coalesce((r.e->>'id')::uuid = any(v_applied_ids), false)),
      '{}'::uuid[]
    )
  into v_applied_json, v_rejected_json, v_rejected_ids
  from jsonb_array_elements(p_rows) with ordinality as r(e, ord);

  if cardinality(v_rejected_ids) > 0 then
    execute format(
      'insert into public.audit_log (household_id, table_name, row_id, action, old_data, new_data, changed_by)
       select $1, $2, (r.e->>''id'')::uuid, ''rejected'', to_jsonb(t), r.e, auth.uid()
       from jsonb_array_elements($3) with ordinality as r(e, ord)
       left join public.%I as t on t.id = (r.e->>''id'')::uuid
       where (r.e->>''id'')::uuid = any($4)
       order by r.ord',
      p_table
    )
    using v_household_id, p_table, p_rows, v_rejected_ids;
  end if;

  return jsonb_build_object(
    'applied', v_applied_json,
    'rejected', v_rejected_json
  );
end;
$$;

revoke all on function public.apply_changes(text, jsonb) from public, anon;
grant execute on function public.apply_changes(text, jsonb) to authenticated;

-- 8. Triggers, RLS policies, and realtime publication for debts.
create trigger debts_sync_before_write
  before insert or update on public.debts
  for each row execute function public.sync_before_write();
create trigger debts_audit_after_write
  after insert or update on public.debts
  for each row execute function public.audit_after_write();

alter table public.debts enable row level security;

create policy debts_select_member
  on public.debts for select to authenticated
  using (public.is_member(household_id));
create policy debts_insert_member
  on public.debts for insert to authenticated
  with check (public.is_member(household_id));
create policy debts_update_member
  on public.debts for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

alter publication supabase_realtime add table public.debts;
