begin;
select plan(94);

-- Helpers for row-count checks and deterministic HLC timestamps relative to transaction now().
create function pg_temp.exec_row_count(stmt text) returns integer
language plpgsql
as $$
declare
  affected integer;
begin
  execute stmt;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create function pg_temp.make_hlc(offset_ms bigint, node text default 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') returns text
language sql
stable
as $$
  select lpad((floor(extract(epoch from now()) * 1000)::bigint + offset_ms)::text, 15, '0')
    || '-00000-' || node;
$$;

grant execute on function pg_temp.exec_row_count(text) to authenticated, anon;
grant execute on function pg_temp.make_hlc(bigint, text) to authenticated, anon;

-- Metadata: 4 new tables exist with RLS enabled, realtime enabled, and required indexes.
select is(
  (select relrowsecurity from pg_class where oid = to_regclass('public.goals')),
  true,
  'RLS is enabled on goals'
);
select is(
  (select relrowsecurity from pg_class where oid = to_regclass('public.recurring_rules')),
  true,
  'RLS is enabled on recurring_rules'
);
select is(
  (select relrowsecurity from pg_class where oid = to_regclass('public.budgets')),
  true,
  'RLS is enabled on budgets'
);
select is(
  (select relrowsecurity from pg_class where oid = to_regclass('public.period_closes')),
  true,
  'RLS is enabled on period_closes'
);

select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'goals'
  ),
  'goals is in supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'recurring_rules'
  ),
  'recurring_rules is in supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'budgets'
  ),
  'budgets is in supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'period_closes'
  ),
  'period_closes is in supabase_realtime publication'
);

select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = to_regclass('public.goals')
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'goals has composite index on (household_id, server_seq)'
);
select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = to_regclass('public.recurring_rules')
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'recurring_rules has composite index on (household_id, server_seq)'
);
select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = to_regclass('public.budgets')
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'budgets has composite index on (household_id, server_seq)'
);
select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    join pg_attribute a3 on a3.attrelid = i.indrelid and a3.attnum = i.indkey[2]
    where i.indrelid = to_regclass('public.budgets')
      and a1.attname = 'household_id'
      and a2.attname = 'category_id'
      and a3.attname = 'period_start'
  ),
  'budgets has composite index on (household_id, category_id, period_start)'
);
select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = to_regclass('public.period_closes')
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'period_closes has composite index on (household_id, server_seq)'
);

-- Metadata: validation functions and set_member_income overloads.
select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.splits_valid(jsonb, bigint, text)')
      and prorettype = 'boolean'::regtype
      and provolatile = 'i'
      and proconfig @> array['search_path=public']
  ),
  'splits_valid(jsonb, bigint, text) is immutable returning boolean with search_path=public'
);
select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.tags_valid(text[])')
      and prorettype = 'boolean'::regtype
      and provolatile = 'i'
      and proconfig @> array['search_path=public']
  ),
  'tags_valid(text[]) is immutable returning boolean with search_path=public'
);

select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.set_member_income(uuid, uuid, text, bigint, bigint)')
      and prorettype = 'void'::regtype
      and prosecdef = true
      and proconfig @> array['search_path=public']
  ),
  '5-arg set_member_income is security definer returning void with search_path=public'
);
select is(
  has_function_privilege('anon', 'public.set_member_income(uuid, uuid, text, bigint, bigint)', 'execute'),
  false,
  'anon cannot execute 5-arg set_member_income'
);
select is(
  has_function_privilege('public', 'public.set_member_income(uuid, uuid, text, bigint, bigint)', 'execute'),
  false,
  'public cannot execute 5-arg set_member_income'
);
select is(
  has_function_privilege('authenticated', 'public.set_member_income(uuid, uuid, text, bigint, bigint)', 'execute'),
  true,
  'authenticated can execute 5-arg set_member_income'
);
select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.set_member_income(uuid, uuid, text, bigint)')
      and prorettype = 'void'::regtype
      and prosecdef = true
  )
  and has_function_privilege('authenticated', 'public.set_member_income(uuid, uuid, text, bigint)', 'execute'),
  '4-arg set_member_income overload remains intact'
);

-- Metadata: validated check constraints.
select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallets'::regclass
      and conname = 'wallets_kind_check'
      and contype = 'c'
      and convalidated = true
  ),
  'wallets_kind_check is validated'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.household_members'::regclass
      and conname = 'household_members_expected_income_check'
      and contype = 'c'
      and convalidated = true
  ),
  'household_members_expected_income_check is validated'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.transactions'::regclass
      and conname = 'transactions_splits_check'
      and contype = 'c'
      and convalidated = true
  ),
  'transactions_splits_check is validated'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.transactions'::regclass
      and conname = 'transactions_tags_check'
      and contype = 'c'
      and convalidated = true
  ),
  'transactions_tags_check is validated'
);

-- Seed test users, households, and Stage 1 baseline rows before Stage 2a operations.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    'd1111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'admin-2a@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'd2222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'member-2a@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'd3333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'adminb-2a@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

insert into public.households (id, name) values
  ('daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Rumah Rencana A'),
  ('dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Rumah Rencana B');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'd1111111-1111-1111-1111-111111111111', 'admin', 'Admin A'),
  ('daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'd2222222-2222-2222-2222-222222222222', 'member', 'Member A'),
  ('dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'd3333333-3333-3333-3333-333333333333', 'admin', 'Admin B');

insert into public.wallets (id, household_id, hlc, name, kind) values
  ('daaa0001-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Dompet Tunai A', 'cash'),
  ('daaa0001-0000-0000-0000-000000000002', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Penampung A', 'holding'),
  ('dbbb0001-0000-0000-0000-000000000001', 'dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pg_temp.make_hlc(-120000), 'Bank B', 'bank');

insert into public.categories (id, household_id, hlc, name, kind, group_kind) values
  ('daaa0002-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Dapur', 'expense', 'needs'),
  ('daaa0002-0000-0000-0000-000000000002', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Anak', 'expense', 'needs'),
  ('daaa0002-0000-0000-0000-000000000003', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Gaji', 'income', null),
  ('dbbb0002-0000-0000-0000-000000000001', 'dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pg_temp.make_hlc(-120000), 'Makan B', 'expense', 'needs');

insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, category_id) values
  (
    'daaa0003-0000-0000-0000-000000000001',
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    pg_temp.make_hlc(-120000),
    'expense',
    '2026-12-08',
    'daaa0001-0000-0000-0000-000000000001',
    50000,
    'daaa0002-0000-0000-0000-000000000001'
  );

-- Seed one row in each new table for Household A (plus one goal in Household B for FK isolation checks).
insert into public.goals (id, household_id, hlc, name, kind, target_months) values
  ('daaa0004-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Dana Darurat A', 'emergency', 6),
  ('dbbb0004-0000-0000-0000-000000000001', 'dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pg_temp.make_hlc(-120000), 'Dana Darurat B', 'emergency', 6);

insert into public.recurring_rules (id, household_id, hlc, name, amount, day_of_month, wallet_id, category_id) values
  ('daaa0005-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'Listrik A', 350000, 10, 'daaa0001-0000-0000-0000-000000000001', 'daaa0002-0000-0000-0000-000000000001'),
  ('dbbb0005-0000-0000-0000-000000000001', 'dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pg_temp.make_hlc(-120000), 'Listrik B', 250000, 15, 'dbbb0001-0000-0000-0000-000000000001', 'dbbb0002-0000-0000-0000-000000000001');

insert into public.budgets (id, household_id, hlc, category_id, period_start, amount) values
  ('daaa0006-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), 'daaa0002-0000-0000-0000-000000000001', '2026-11-25', 1500000);

insert into public.period_closes (id, household_id, hlc, period_start, leftover_moved, goal_id) values
  ('daaa0007-0000-0000-0000-000000000001', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000), '2026-11-25', 250000, 'daaa0004-0000-0000-0000-000000000001');

-- Existing Stage 1 rows remain valid and retain clean defaults.
select is(
  (select count(*)::int from public.wallets where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  2,
  'existing wallets rows remain valid'
);
select is(
  (select expected_income from public.household_members where user_id = 'd2222222-2222-2222-2222-222222222222'),
  null::bigint,
  'existing household_members rows default expected_income to null'
);
select ok(
  (select splits is null and goal_id is null and rule_id is null from public.transactions where id = 'daaa0003-0000-0000-0000-000000000001'),
  'existing transactions rows remain valid with null splits, goal_id, and rule_id'
);

-- Switch to member B: verify cross-household SELECT / INSERT / UPDATE isolation on all 4 new tables.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"d3333333-3333-3333-3333-333333333333","role":"authenticated"}',
  true
);

select is(
  (select count(*)::int from public.goals where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0,
  'member B sees 0 goals in household A'
);
select is(
  (select count(*)::int from public.recurring_rules where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0,
  'member B sees 0 recurring_rules in household A'
);
select is(
  (select count(*)::int from public.budgets where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0,
  'member B sees 0 budgets in household A'
);
select is(
  (select count(*)::int from public.period_closes where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0,
  'member B sees 0 period_closes in household A'
);

select throws_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_amount)
    values ('daaa0004-0000-0000-0000-000000000099', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-10000), 'Hack Goal', 'regular', 100000)$$,
  '42501',
  null,
  'member B fails to insert goal for household A'
);
select throws_ok(
  $$insert into public.recurring_rules (id, household_id, hlc, name, amount, day_of_month)
    values ('daaa0005-0000-0000-0000-000000000099', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-10000), 'Hack Rule', 10000, 1)$$,
  '42501',
  null,
  'member B fails to insert recurring_rule for household A'
);
select throws_ok(
  $$insert into public.budgets (id, household_id, hlc, category_id, period_start, amount)
    values ('daaa0006-0000-0000-0000-000000000099', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-10000), 'daaa0002-0000-0000-0000-000000000001', '2026-12-25', 100000)$$,
  '42501',
  null,
  'member B fails to insert budget for household A'
);
select throws_ok(
  $$insert into public.period_closes (id, household_id, hlc, period_start)
    values ('daaa0007-0000-0000-0000-000000000099', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-10000), '2026-12-25')$$,
  '42501',
  null,
  'member B fails to insert period_close for household A'
);

select is(
  pg_temp.exec_row_count($$update public.goals set name = 'Hacked' where id = 'daaa0004-0000-0000-0000-000000000001'$$),
  0,
  'member B updates 0 goals in household A'
);
select is(
  pg_temp.exec_row_count($$update public.recurring_rules set name = 'Hacked' where id = 'daaa0005-0000-0000-0000-000000000001'$$),
  0,
  'member B updates 0 recurring_rules in household A'
);
select is(
  pg_temp.exec_row_count($$update public.budgets set amount = 999 where id = 'daaa0006-0000-0000-0000-000000000001'$$),
  0,
  'member B updates 0 budgets in household A'
);
select is(
  pg_temp.exec_row_count($$update public.period_closes set leftover_moved = 999 where id = 'daaa0007-0000-0000-0000-000000000001'$$),
  0,
  'member B updates 0 period_closes in household A'
);

-- Switch to regular member of household A.
select set_config(
  'request.jwt.claims',
  '{"sub":"d2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);

-- No DELETE policy on the 4 new synced tables.
select is(
  pg_temp.exec_row_count($$delete from public.goals where id = 'daaa0004-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 goals (no DELETE policy)'
);
select is(
  pg_temp.exec_row_count($$delete from public.recurring_rules where id = 'daaa0005-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 recurring_rules (no DELETE policy)'
);
select is(
  pg_temp.exec_row_count($$delete from public.budgets where id = 'daaa0006-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 budgets (no DELETE policy)'
);
select is(
  pg_temp.exec_row_count($$delete from public.period_closes where id = 'daaa0007-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 period_closes (no DELETE policy)'
);

-- wallets.kind accepts 'savings' and rejects unknown kinds.
select lives_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('daaa0001-0000-0000-0000-000000000003', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-50000), 'Rekening Tabungan', 'savings')$$,
  'wallets.kind accepts savings'
);
select throws_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('daaa0001-0000-0000-0000-000000000099', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-50000), 'Rekening Crypto', 'crypto')$$,
  '23514',
  null,
  'wallets.kind rejects unknown kind'
);

-- Cross-household composite FK checks.
set constraints all immediate;
select throws_ok(
  $$insert into public.recurring_rules (id, household_id, hlc, name, amount, day_of_month, wallet_id)
    values ('daaa0005-0000-0000-0000-000000000091', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-40000), 'Cross Wallet', 10000, 1, 'dbbb0001-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'recurring_rules rejects cross-household wallet_id'
);
select throws_ok(
  $$insert into public.budgets (id, household_id, hlc, category_id, period_start, amount)
    values ('daaa0006-0000-0000-0000-000000000091', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-40000), 'dbbb0002-0000-0000-0000-000000000001', '2026-12-25', 100000)$$,
  '23503',
  null,
  'budgets rejects cross-household category_id'
);
select throws_ok(
  $$insert into public.period_closes (id, household_id, hlc, period_start, goal_id)
    values ('daaa0007-0000-0000-0000-000000000091', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-40000), '2026-12-25', 'dbbb0004-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'period_closes rejects cross-household goal_id'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, to_wallet_id, amount, goal_id)
    values ('daaa0003-0000-0000-0000-000000000091', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-40000), 'transfer', '2026-12-08', 'daaa0001-0000-0000-0000-000000000001', 'daaa0001-0000-0000-0000-000000000002', 10000, 'dbbb0004-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'transactions rejects cross-household goal_id'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, rule_id)
    values ('daaa0003-0000-0000-0000-000000000092', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-40000), 'expense', '2026-12-08', 'daaa0001-0000-0000-0000-000000000001', 10000, 'dbbb0005-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'transactions rejects cross-household rule_id'
);
set constraints all deferred;

-- apply_changes support for new tables, sync_before_write defaults, duplicate budgets, and UNKNOWN_TABLE.
select is(
  public.apply_changes(
    'goals',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0004-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-30000),
        'name', 'Liburan Keluarga',
        'kind', 'regular',
        'target_amount', '12000000',
        'deadline', '2027-06'
      )
    )
  ),
  '{"applied": ["daaa0004-0000-0000-0000-000000000002"], "rejected": []}'::jsonb,
  'apply_changes accepts goals payload'
);
select ok(
  (
    select monthly_contribution = 0
      and opening_amount = 0
      and sort_order = 0
      and server_seq > 0
      and updated_by = 'd2222222-2222-2222-2222-222222222222'::uuid
    from public.goals
    where id = 'daaa0004-0000-0000-0000-000000000002'
  ),
  'goals sync_before_write sets coalesce defaults, server_seq, and updated_by'
);

select is(
  public.apply_changes(
    'recurring_rules',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0005-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-29000),
        'name', 'Internet Rumah',
        'amount', '400000',
        'day_of_month', 20,
        'wallet_id', 'daaa0001-0000-0000-0000-000000000001',
        'category_id', 'daaa0002-0000-0000-0000-000000000001'
      )
    )
  ),
  '{"applied": ["daaa0005-0000-0000-0000-000000000002"], "rejected": []}'::jsonb,
  'apply_changes accepts recurring_rules payload'
);
select ok(
  (
    select is_subscription = false
      and sort_order = 0
      and server_seq > 0
    from public.recurring_rules
    where id = 'daaa0005-0000-0000-0000-000000000002'
  ),
  'recurring_rules sync_before_write sets coalesce defaults and server_seq'
);

select is(
  public.apply_changes(
    'budgets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0006-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-28000),
        'category_id', 'daaa0002-0000-0000-0000-000000000001',
        'period_start', '2026-12-25',
        'amount', '2000000'
      ),
      jsonb_build_object(
        'id', 'daaa0006-0000-0000-0000-000000000003',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-27000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'category_id', 'daaa0002-0000-0000-0000-000000000001',
        'period_start', '2026-12-25',
        'amount', '2500000'
      )
    )
  ),
  '{"applied": ["daaa0006-0000-0000-0000-000000000002", "daaa0006-0000-0000-0000-000000000003"], "rejected": []}'::jsonb,
  'apply_changes accepts budgets including concurrent rows for same category and period'
);
select is(
  (
    select count(*)::int from public.budgets
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and category_id = 'daaa0002-0000-0000-0000-000000000001'
      and period_start = '2026-12-25'
  ),
  2,
  'budgets has no unique constraint on (household_id, category_id, period_start)'
);

select is(
  public.apply_changes(
    'period_closes',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0007-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-26000),
        'period_start', '2026-12-25',
        'goal_id', 'daaa0004-0000-0000-0000-000000000002'
      )
    )
  ),
  '{"applied": ["daaa0007-0000-0000-0000-000000000002"], "rejected": []}'::jsonb,
  'apply_changes accepts period_closes payload'
);
select ok(
  (
    select leftover_moved = 0 and server_seq > 0
    from public.period_closes
    where id = 'daaa0007-0000-0000-0000-000000000002'
  ),
  'period_closes sync_before_write defaults leftover_moved and sets server_seq'
);

select throws_ok(
  $$select public.apply_changes('unknown_table', '[]'::jsonb)$$,
  'P0001',
  'UNKNOWN_TABLE',
  'apply_changes rejects unknown_table with UNKNOWN_TABLE'
);

select ok(
  exists (
    select 1 from public.audit_log
    where table_name = 'budgets'
      and row_id = 'daaa0006-0000-0000-0000-000000000002'
      and action = 'insert'
  ),
  'new synced tables record audit_log entries'
);

-- Update transaction via apply_changes without goal_id/rule_id preserves existing goal_id/rule_id.
select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0003-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-20000),
        'kind', 'expense',
        'occurred_on', '2026-12-08',
        'wallet_id', 'daaa0001-0000-0000-0000-000000000001',
        'amount', '400000',
        'category_id', 'daaa0002-0000-0000-0000-000000000001',
        'goal_id', 'daaa0004-0000-0000-0000-000000000002',
        'rule_id', 'daaa0005-0000-0000-0000-000000000002',
        'note', 'Tagihan Internet'
      )
    )
  ),
  '{"applied": ["daaa0003-0000-0000-0000-000000000002"], "rejected": []}'::jsonb,
  'apply_changes inserts transaction with goal_id and rule_id'
);

select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'daaa0003-0000-0000-0000-000000000002',
        'household_id', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-10000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'kind', 'expense',
        'occurred_on', '2026-12-08',
        'wallet_id', 'daaa0001-0000-0000-0000-000000000001',
        'amount', '405000',
        'category_id', 'daaa0002-0000-0000-0000-000000000001',
        'note', 'Koreksi dari klien lama'
      )
    )
  ),
  '{"applied": ["daaa0003-0000-0000-0000-000000000002"], "rejected": []}'::jsonb,
  'apply_changes updates transaction when Stage 1 payload omits goal_id and rule_id'
);

select ok(
  (
    select amount = 405000
      and note = 'Koreksi dari klien lama'
      and goal_id = 'daaa0004-0000-0000-0000-000000000002'::uuid
      and rule_id = 'daaa0005-0000-0000-0000-000000000002'::uuid
    from public.transactions
    where id = 'daaa0003-0000-0000-0000-000000000002'
  ),
  'sync_before_write preserves goal_id and rule_id when omitted in UPDATE payload'
);

-- Goal check constraints.
select throws_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_months)
    values ('daaa0004-0000-0000-0000-000000000010', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-5000), 'Darurat Tanpa Bulan', 'emergency', null)$$,
  '23514',
  null,
  'emergency goal without target_months fails'
);
select throws_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_amount)
    values ('daaa0004-0000-0000-0000-000000000011', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-5000), 'Reguler Tanpa Target', 'regular', null)$$,
  '23514',
  null,
  'regular goal without target_amount fails'
);
select throws_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_amount, deadline)
    values ('daaa0004-0000-0000-0000-000000000012', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-5000), 'Deadline Salah', 'regular', 1000000, '2027-13')$$,
  '23514',
  null,
  'goal with invalid deadline month fails'
);
select lives_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_months)
    values ('daaa0004-0000-0000-0000-000000000013', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-5000), 'Darurat Valid', 'emergency', 6)$$,
  'emergency goal with target_months succeeds'
);
select lives_ok(
  $$insert into public.goals (id, household_id, hlc, name, kind, target_amount, deadline)
    values ('daaa0004-0000-0000-0000-000000000014', 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-5000), 'Reguler Valid', 'regular', 15000000, '2027-08')$$,
  'regular goal with target_amount and valid deadline succeeds'
);

-- Transaction splits check constraint.
select lives_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000010',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"300000"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"120000"}]'::jsonb
    )$$,
  'expense transaction 420000 with valid 2-part splits summing to 420000 succeeds'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000011',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"300000"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"119000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits summing to 419000 for 420000 expense fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000012',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"420000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with only 1 part fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000013',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"300000"},{"category_id":"DAAA0002-0000-0000-0000-000000000001","amount":"120000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with duplicate category_id fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000014',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"420000"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"0"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with amount "0" fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000015',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":300000},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":120000}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with numeric json amount instead of string fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000016',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'income',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"300000"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"120000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits on income transaction fails'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000017',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001","amount":"99999999999999999999999"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"120000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with bigint overflow string fails check constraint cleanly'
);

select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, splits)
    values (
      'daaa0003-0000-0000-0000-000000000018',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-4000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      420000,
      '[{"category_id":"daaa0002-0000-0000-0000-000000000001"},{"category_id":"daaa0002-0000-0000-0000-000000000002","amount":"120000"}]'::jsonb
    )$$,
  '23514',
  null,
  'splits with missing amount key fails check constraint'
);

-- Transaction tags check constraint.
select lives_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, tags)
    values (
      'daaa0003-0000-0000-0000-000000000020',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-3000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      50000,
      array['mudik2027', 'renov-dapur']
    )$$,
  'tags with valid lowercase slug characters succeed'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, tags)
    values (
      'daaa0003-0000-0000-0000-000000000021',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-3000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      50000,
      array['Mudik']
    )$$,
  '23514',
  null,
  'tags with uppercase characters fail'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, tags)
    values (
      'daaa0003-0000-0000-0000-000000000022',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-3000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      50000,
      array['a b']
    )$$,
  '23514',
  null,
  'tags with whitespace fail'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, tags)
    values (
      'daaa0003-0000-0000-0000-000000000023',
      'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      pg_temp.make_hlc(-3000),
      'expense',
      '2026-12-08',
      'daaa0001-0000-0000-0000-000000000001',
      50000,
      array['x', 'x']
    )$$,
  '23514',
  null,
  'duplicate tags fail'
);

-- 5-arg set_member_income authorization and behavior.
select lives_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null,
    8000000
  )$$,
  'member can set own expected_income via 5-arg set_member_income'
);
select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null') || ':' || coalesce(expected_income::text, 'null')
    from public.household_members
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'd2222222-2222-2222-2222-222222222222'
  ),
  'fixed:null:8000000',
  'member fixed income stores expected_income and clears monthly_allowance'
);

select throws_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd1111111-1111-1111-1111-111111111111'::uuid,
    'fixed',
    null,
    9000000
  )$$,
  '42501',
  'FORBIDDEN',
  'member cannot set another member expected_income via 5-arg set_member_income'
);

-- Switch to admin of household A.
select set_config(
  'request.jwt.claims',
  '{"sub":"d1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select lives_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    3500000,
    9999999
  )$$,
  'admin can set irregular allowance for another member via 5-arg set_member_income'
);
select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null') || ':' || coalesce(expected_income::text, 'null')
    from public.household_members
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'd2222222-2222-2222-2222-222222222222'
  ),
  'irregular:3500000:null',
  'irregular mode stores monthly_allowance and clears expected_income to null'
);

select lives_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null,
    7500000
  )$$,
  'admin can set fixed expected_income for another member via 5-arg set_member_income'
);
select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null') || ':' || coalesce(expected_income::text, 'null')
    from public.household_members
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'd2222222-2222-2222-2222-222222222222'
  ),
  'fixed:null:7500000',
  'admin update stores fixed expected_income'
);

select throws_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null,
    0
  )$$,
  'P0001',
  'INVALID_EXPECTED_INCOME',
  '5-arg set_member_income rejects non-positive expected_income'
);

select lives_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    3200000
  )$$,
  '4-arg set_member_income overload still works alongside 5-arg version'
);
select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null') || ':' || coalesce(expected_income::text, 'null')
    from public.household_members
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'd2222222-2222-2222-2222-222222222222'
  ),
  'irregular:3200000:7500000',
  '4-arg set_member_income does not touch expected_income'
);

select lives_ok(
  $$select public.set_member_income(
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'd2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null,
    null
  )$$,
  '5-arg set_member_income allows null expected_income for fixed mode'
);

-- Table-level expected_income check constraint as postgres.
reset role;
select set_config('request.jwt.claims', '', true);

select throws_ok(
  $$update public.household_members
    set expected_income = -1000
    where household_id = 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'd2222222-2222-2222-2222-222222222222'$$,
  '23514',
  null,
  'household_members_expected_income_check rejects non-positive expected_income'
);

select lives_ok(
  $$set constraints all immediate$$,
  'all deferred FK constraints resolve cleanly'
);

select * from finish();
rollback;
