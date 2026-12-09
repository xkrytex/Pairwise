-- Expand wallets.kind non-destructively to support savings accounts/goals tracking.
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
    'investment', 'gold', 'receivable', 'debt', 'arisan', 'holding', 'savings'
  )) not valid;

alter table public.wallets
  validate constraint wallets_kind_check;

-- Add expected_income for fixed-income household members alongside the 4-arg Stage 1 RPC.
alter table public.household_members
  add column expected_income bigint;

alter table public.household_members
  add constraint household_members_expected_income_check
  check (expected_income is null or expected_income > 0) not valid;

alter table public.household_members
  validate constraint household_members_expected_income_check;

create or replace function public.set_member_income(
  p_household_id uuid,
  p_user_id uuid,
  p_income_kind text,
  p_monthly_allowance bigint,
  p_expected_income bigint
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_id uuid := auth.uid();
  v_allowance bigint;
  v_expected_income bigint;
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
    v_expected_income := null;
  else
    if p_expected_income is not null and p_expected_income <= 0 then
      raise exception 'INVALID_EXPECTED_INCOME' using errcode = 'P0001';
    end if;
    v_allowance := null;
    v_expected_income := p_expected_income;
  end if;

  update public.household_members
  set income_kind = p_income_kind,
      monthly_allowance = v_allowance,
      expected_income = v_expected_income
  where household_id = p_household_id
    and user_id = p_user_id;
end;
$$;

revoke all on function public.set_member_income(uuid, uuid, text, bigint, bigint) from public, anon;
grant execute on function public.set_member_income(uuid, uuid, text, bigint, bigint) to authenticated;

-- Synced planning tables for Stage 2a.
create table public.goals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  name text not null check (char_length(trim(name)) between 1 and 60 and char_length(name) <= 60),
  kind text not null check (kind in ('emergency', 'regular')),
  target_amount bigint check (target_amount is null or target_amount > 0),
  target_months smallint check (target_months is null or target_months between 1 and 24),
  deadline text check (deadline is null or deadline ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  monthly_contribution bigint not null default 0 check (monthly_contribution >= 0),
  opening_amount bigint not null default 0 check (opening_amount >= 0),
  sort_order int not null default 0,
  unique (household_id, id),
  constraint goals_kind_target_check check (
    (kind = 'emergency' and target_months is not null)
    or (kind = 'regular' and target_amount is not null)
  )
);

create table public.recurring_rules (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  name text not null check (char_length(trim(name)) between 1 and 60 and char_length(name) <= 60),
  amount bigint not null check (amount > 0),
  day_of_month smallint not null check (day_of_month between 1 and 31),
  wallet_id uuid,
  category_id uuid,
  is_subscription boolean not null default false,
  remaining_count int check (remaining_count is null or remaining_count >= 0),
  sort_order int not null default 0,
  unique (household_id, id),
  foreign key (household_id, wallet_id)
    references public.wallets(household_id, id) deferrable initially deferred,
  foreign key (household_id, category_id)
    references public.categories(household_id, id) deferrable initially deferred
);

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  category_id uuid not null,
  period_start date not null,
  amount bigint not null check (amount >= 0),
  unique (household_id, id),
  foreign key (household_id, category_id)
    references public.categories(household_id, id) deferrable initially deferred
);

create table public.period_closes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  period_start date not null,
  leftover_moved bigint not null default 0 check (leftover_moved >= 0),
  goal_id uuid,
  unique (household_id, id),
  foreign key (household_id, goal_id)
    references public.goals(household_id, id) deferrable initially deferred
);

create index goals_household_server_seq_idx
  on public.goals (household_id, server_seq);

create index recurring_rules_household_server_seq_idx
  on public.recurring_rules (household_id, server_seq);
create index recurring_rules_household_wallet_idx
  on public.recurring_rules (household_id, wallet_id) where wallet_id is not null;
create index recurring_rules_household_category_idx
  on public.recurring_rules (household_id, category_id) where category_id is not null;

create index budgets_household_server_seq_idx
  on public.budgets (household_id, server_seq);
-- Intentionally non-unique so concurrent offline budget edits sync and resolve by highest HLC.
create index budgets_household_category_period_idx
  on public.budgets (household_id, category_id, period_start);

create index period_closes_household_server_seq_idx
  on public.period_closes (household_id, server_seq);
create index period_closes_household_goal_idx
  on public.period_closes (household_id, goal_id) where goal_id is not null;

-- Validation helpers and extensions on transactions.
create or replace function public.splits_valid(
  p_splits jsonb,
  p_amount bigint,
  p_kind text
)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_elem jsonb;
  v_cat text;
  v_amt_text text;
  v_amt bigint;
  v_sum numeric := 0;
  v_seen text[] := '{}'::text[];
begin
  if p_splits is null then
    return true;
  end if;

  if p_kind is distinct from 'expense'
     or p_amount is null
     or jsonb_typeof(p_splits) is distinct from 'array'
     or jsonb_array_length(p_splits) < 2 then
    return false;
  end if;

  for v_elem in select value from jsonb_array_elements(p_splits)
  loop
    if jsonb_typeof(v_elem) is distinct from 'object' then
      return false;
    end if;

    if jsonb_typeof(v_elem->'category_id') is distinct from 'string'
       or jsonb_typeof(v_elem->'amount') is distinct from 'string' then
      return false;
    end if;

    v_cat := lower(v_elem->>'category_id');
    if v_cat is null or v_cat !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return false;
    end if;

    if v_cat = any(v_seen) then
      return false;
    end if;
    v_seen := array_append(v_seen, v_cat);

    v_amt_text := v_elem->>'amount';
    if v_amt_text is null or v_amt_text !~ '^[1-9][0-9]*$' then
      return false;
    end if;

    begin
      v_amt := v_amt_text::bigint;
    exception
      when numeric_value_out_of_range then
        return false;
    end;

    if v_amt <= 0 then
      return false;
    end if;

    v_sum := v_sum + v_amt;
  end loop;

  return coalesce(v_sum = p_amount::numeric, false);
end;
$$;

create or replace function public.tags_valid(p_tags text[])
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_tags is null or cardinality(p_tags) = 0 then true
    else (
      select coalesce(bool_and(t is not null and t ~ '^[a-z0-9-]{1,30}$'), false)
         and count(distinct t) = cardinality(p_tags)
      from unnest(p_tags) as t
    )
  end;
$$;

alter table public.transactions
  add column splits jsonb,
  add column goal_id uuid,
  add column rule_id uuid;

alter table public.transactions
  add constraint transactions_household_goal_fkey
    foreign key (household_id, goal_id)
    references public.goals(household_id, id) deferrable initially deferred,
  add constraint transactions_household_rule_fkey
    foreign key (household_id, rule_id)
    references public.recurring_rules(household_id, id) deferrable initially deferred;

create index transactions_household_goal_idx
  on public.transactions (household_id, goal_id) where goal_id is not null;
create index transactions_household_rule_idx
  on public.transactions (household_id, rule_id) where rule_id is not null;

alter table public.transactions
  add constraint transactions_splits_check
  check (public.splits_valid(splits, amount, kind)) not valid;

alter table public.transactions
  validate constraint transactions_splits_check;

alter table public.transactions
  add constraint transactions_tags_check
  check (public.tags_valid(tags)) not valid;

alter table public.transactions
  validate constraint transactions_tags_check;

-- Extend sync_before_write with defaults for new tables and legacy-client link preservation on transactions.
create or replace function public.sync_before_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.server_seq := nextval('public.sync_seq');
  new.updated_by := auth.uid();

  -- jsonb_populate_recordset in apply_changes emits NULL for omitted keys instead of column defaults.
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
    elsif tg_table_name = 'goals' then
      new.monthly_contribution := coalesce(new.monthly_contribution, old.monthly_contribution, 0);
      new.opening_amount := coalesce(new.opening_amount, old.opening_amount, 0);
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'recurring_rules' then
      new.is_subscription := coalesce(new.is_subscription, old.is_subscription, false);
      new.sort_order := coalesce(new.sort_order, old.sort_order, 0);
    elsif tg_table_name = 'period_closes' then
      new.leftover_moved := coalesce(new.leftover_moved, old.leftover_moved, 0);
    end if;
  end if;

  return new;
end;
$$;

-- Extend apply_changes allowed table list to include Stage 2a synced tables.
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
    'wallets', 'categories', 'goals', 'recurring_rules', 'transactions', 'budgets', 'period_closes'
  ) then
    raise exception 'UNKNOWN_TABLE' using errcode = 'P0001';
  end if;

  select hm.household_id
  into v_household_id
  from public.household_members hm
  where hm.user_id = auth.uid();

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

-- Sync triggers, audit triggers, RLS policies, and realtime publication for new tables.
create trigger goals_sync_before_write
  before insert or update on public.goals
  for each row execute function public.sync_before_write();
create trigger goals_audit_after_write
  after insert or update on public.goals
  for each row execute function public.audit_after_write();

create trigger recurring_rules_sync_before_write
  before insert or update on public.recurring_rules
  for each row execute function public.sync_before_write();
create trigger recurring_rules_audit_after_write
  after insert or update on public.recurring_rules
  for each row execute function public.audit_after_write();

create trigger budgets_sync_before_write
  before insert or update on public.budgets
  for each row execute function public.sync_before_write();
create trigger budgets_audit_after_write
  after insert or update on public.budgets
  for each row execute function public.audit_after_write();

create trigger period_closes_sync_before_write
  before insert or update on public.period_closes
  for each row execute function public.sync_before_write();
create trigger period_closes_audit_after_write
  after insert or update on public.period_closes
  for each row execute function public.audit_after_write();

alter table public.goals enable row level security;
alter table public.recurring_rules enable row level security;
alter table public.budgets enable row level security;
alter table public.period_closes enable row level security;

create policy goals_select_member
  on public.goals for select to authenticated
  using (public.is_member(household_id));
create policy goals_insert_member
  on public.goals for insert to authenticated
  with check (public.is_member(household_id));
create policy goals_update_member
  on public.goals for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

create policy recurring_rules_select_member
  on public.recurring_rules for select to authenticated
  using (public.is_member(household_id));
create policy recurring_rules_insert_member
  on public.recurring_rules for insert to authenticated
  with check (public.is_member(household_id));
create policy recurring_rules_update_member
  on public.recurring_rules for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

create policy budgets_select_member
  on public.budgets for select to authenticated
  using (public.is_member(household_id));
create policy budgets_insert_member
  on public.budgets for insert to authenticated
  with check (public.is_member(household_id));
create policy budgets_update_member
  on public.budgets for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

create policy period_closes_select_member
  on public.period_closes for select to authenticated
  using (public.is_member(household_id));
create policy period_closes_insert_member
  on public.period_closes for insert to authenticated
  with check (public.is_member(household_id));
create policy period_closes_update_member
  on public.period_closes for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

alter publication supabase_realtime add table
  public.goals,
  public.recurring_rules,
  public.budgets,
  public.period_closes;
