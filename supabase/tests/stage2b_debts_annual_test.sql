begin;
select plan(42);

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

grant execute on function pg_temp.exec_row_count(text) to authenticated, anon, service_role;
grant execute on function pg_temp.make_hlc(bigint, text) to authenticated, anon, service_role;

-- 1-5. Metadata: debts table, RLS, realtime, index, remove_member privileges.
select is(
  (select relrowsecurity from pg_class where oid = to_regclass('public.debts')),
  true,
  'RLS is enabled on debts'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'debts'
  ),
  'debts is in supabase_realtime publication'
);
select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = to_regclass('public.debts')
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'debts has composite index on (household_id, server_seq)'
);
select is(
  has_function_privilege('authenticated', 'public.remove_member(uuid, uuid)', 'execute'),
  false,
  'authenticated cannot execute remove_member'
);
select is(
  has_function_privilege('service_role', 'public.remove_member(uuid, uuid)', 'execute'),
  true,
  'service_role can execute remove_member'
);

-- Seed two households A (admin_a, member_a) and B (admin_b) with existing Stage 2a rows.
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111101', 'admin_a_2b@test.local'),
  ('11111111-1111-4111-8111-111111111102', 'member_a_2b@test.local'),
  ('11111111-1111-4111-8111-111111111103', 'admin_b_2b@test.local');

insert into public.households (id, name, payday, timezone) values
  ('22222222-2222-4222-8222-222222222201', 'Keluarga A 2b', 25, 'Asia/Jakarta'),
  ('22222222-2222-4222-8222-222222222202', 'Keluarga B 2b', 25, 'Asia/Jakarta');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('22222222-2222-4222-8222-222222222201', '11111111-1111-4111-8111-111111111101', 'admin', 'Budi'),
  ('22222222-2222-4222-8222-222222222201', '11111111-1111-4111-8111-111111111102', 'member', 'Rina'),
  ('22222222-2222-4222-8222-222222222202', '11111111-1111-4111-8111-111111111103', 'admin', 'Doni');

-- Existing Stage 2a rows remain valid.
insert into public.wallets (id, household_id, hlc, server_seq, name, kind, opening_balance) values
  ('33333333-3333-4333-8333-333333333301', '22222222-2222-4222-8222-222222222201', pg_temp.make_hlc(-5000), 1, 'BCA', 'bank', 5000000),
  ('33333333-3333-4333-8333-333333333302', '22222222-2222-4222-8222-222222222201', pg_temp.make_hlc(-4900), 2, 'Tabungan', 'savings', 1000000);

insert into public.goals (id, household_id, hlc, server_seq, name, kind, target_months, monthly_contribution, opening_amount) values
  ('44444444-4444-4444-8444-444444444401', '22222222-2222-4222-8222-222222222201', pg_temp.make_hlc(-4800), 3, 'Dana darurat', 'emergency', 6, 1500000, 1000000);

insert into public.recurring_rules (id, household_id, hlc, server_seq, name, amount, day_of_month, wallet_id, remaining_count) values
  ('55555555-5555-4555-8555-555555555501', '22222222-2222-4222-8222-222222222201', pg_temp.make_hlc(-4700), 4, 'Listrik', 350000, 10, '33333333-3333-4333-8333-333333333301', null);

insert into public.transactions (id, household_id, hlc, server_seq, kind, occurred_on, wallet_id, amount, note) values
  ('77777777-7777-4777-8777-777777777700', '22222222-2222-4222-8222-222222222201', pg_temp.make_hlc(-4650), 5, 'expense', '2026-12-07', '33333333-3333-4333-8333-333333333301', 50000, 'Belanja lama');

-- 6. Existing rows exist and remain valid.
select is(
  (select count(*)::int from public.goals where id = '44444444-4444-4444-8444-444444444401')
  + (select count(*)::int from public.recurring_rules where id = '55555555-5555-4555-8555-555555555501')
  + (select count(*)::int from public.transactions where id = '77777777-7777-4777-8777-777777777700' and debt_id is null),
  3,
  'Existing Stage 2a goals, recurring_rules, and transactions remain valid'
);

-- Act as admin_a (household A).
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111101', true);
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111101","role":"authenticated"}', true);

-- 7. apply_changes('debts', ...) succeeds for member.
select is(
  (
    select public.apply_changes(
      'debts',
      jsonb_build_array(
        jsonb_build_object(
          'id', '66666666-6666-4666-8666-666666666601',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-4000),
          'name', 'Kak Dewi',
          'direction', 'owe',
          'promise', 'Sebelum Lebaran'
        )
      )
    )->'applied'
  ),
  '["66666666-6666-4666-8666-666666666601"]'::jsonb,
  'apply_changes(debts) applies row for household member'
);

-- 8. sort_order defaults to 0 on debts insert via apply_changes.
select is(
  (select sort_order from public.debts where id = '66666666-6666-4666-8666-666666666601'),
  0,
  'debts.sort_order defaults to 0 on apply_changes insert'
);

-- 9. adjustment transaction +1000000 with debt_id succeeds.
select is(
  (
    select public.apply_changes(
      'transactions',
      jsonb_build_array(
        jsonb_build_object(
          'id', '77777777-7777-4777-8777-777777777701',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3900),
          'kind', 'adjustment',
          'occurred_on', '2026-12-08',
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'amount', '1000000',
          'note', 'Pinjam dari Kak Dewi',
          'debt_id', '66666666-6666-4666-8666-666666666601'
        )
      )
    )->'applied'
  ),
  '["77777777-7777-4777-8777-777777777701"]'::jsonb,
  'adjustment transaction with debt_id succeeds'
);

-- 10. expense transaction with debt_id fails check constraint.
select throws_ok(
  $$
    select public.apply_changes(
      'transactions',
      jsonb_build_array(
        jsonb_build_object(
          'id', '77777777-7777-4777-8777-777777777702',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3800),
          'kind', 'expense',
          'occurred_on', '2026-12-08',
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'amount', '50000',
          'debt_id', '66666666-6666-4666-8666-666666666601'
        )
      )
    );
  $$,
  '23514',
  null,
  'expense transaction with debt_id is rejected'
);

-- 11. Updating transaction via apply_changes without debt_id preserves existing debt_id.
select is(
  (
    select public.apply_changes(
      'transactions',
      jsonb_build_array(
        jsonb_build_object(
          'id', '77777777-7777-4777-8777-777777777701',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3700),
          'kind', 'adjustment',
          'occurred_on', '2026-12-08',
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'amount', '1000000',
          'note', 'Pinjam dari Kak Dewi (edited by 2a client)'
        )
      )
    )->'applied'
  ),
  '["77777777-7777-4777-8777-777777777701"]'::jsonb,
  'legacy update without debt_id applies cleanly'
);
-- 12. Verify debt_id was preserved.
select is(
  (select debt_id from public.transactions where id = '77777777-7777-4777-8777-777777777701'),
  '66666666-6666-4666-8666-666666666601'::uuid,
  'sync_before_write preserves existing transactions.debt_id on update when omitted'
);

-- 13. Annual goal without deadline fails.
select throws_ok(
  $$
    select public.apply_changes(
      'goals',
      jsonb_build_array(
        jsonb_build_object(
          'id', '44444444-4444-4444-8444-444444444402',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3600),
          'name', 'Pajak motor',
          'kind', 'annual',
          'target_amount', '450000',
          'deadline', null
        )
      )
    );
  $$,
  '23514',
  null,
  'annual goal without deadline fails check constraint'
);

-- 14. Annual goal with target_amount and deadline succeeds.
select is(
  (
    select public.apply_changes(
      'goals',
      jsonb_build_array(
        jsonb_build_object(
          'id', '44444444-4444-4444-8444-444444444402',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3500),
          'name', 'Pajak motor',
          'kind', 'annual',
          'target_amount', '450000',
          'deadline', '2027-03',
          'opening_amount', '150000'
        )
      )
    )->'applied'
  ),
  '["44444444-4444-4444-8444-444444444402"]'::jsonb,
  'annual goal with target_amount and deadline succeeds'
);

-- 15. Expense transaction with goal_id (annual cost payment) succeeds.
select is(
  (
    select public.apply_changes(
      'transactions',
      jsonb_build_array(
        jsonb_build_object(
          'id', '77777777-7777-4777-8777-777777777703',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3400),
          'kind', 'expense',
          'occurred_on', '2026-12-08',
          'wallet_id', '33333333-3333-4333-8333-333333333302',
          'amount', '150000',
          'note', 'Pajak motor',
          'goal_id', '44444444-4444-4444-8444-444444444402'
        )
      )
    )->'applied'
  ),
  '["77777777-7777-4777-8777-777777777703"]'::jsonb,
  'expense transaction with goal_id succeeds for annual cost payment'
);

-- 16. recurring_rule with loan_principal without loan_total_count fails.
select throws_ok(
  $$
    select public.apply_changes(
      'recurring_rules',
      jsonb_build_array(
        jsonb_build_object(
          'id', '55555555-5555-4555-8555-555555555502',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3300),
          'name', 'Cicilan motor',
          'amount', '850000',
          'day_of_month', 18,
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'remaining_count', 14,
          'loan_principal', '16000000',
          'loan_total_count', null
        )
      )
    );
  $$,
  '23514',
  null,
  'recurring_rule with loan_principal without loan_total_count fails'
);

-- 17. recurring_rule with loan_total_count (10) < remaining_count (14) fails.
select throws_ok(
  $$
    select public.apply_changes(
      'recurring_rules',
      jsonb_build_array(
        jsonb_build_object(
          'id', '55555555-5555-4555-8555-555555555502',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3200),
          'name', 'Cicilan motor',
          'amount', '850000',
          'day_of_month', 18,
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'remaining_count', 14,
          'loan_principal', '16000000',
          'loan_total_count', 10
        )
      )
    );
  $$,
  '23514',
  null,
  'recurring_rule with loan_total_count < remaining_count fails'
);

-- 18. recurring_rule with loan_total_count 24 and remaining_count 14 succeeds.
select is(
  (
    select public.apply_changes(
      'recurring_rules',
      jsonb_build_array(
        jsonb_build_object(
          'id', '55555555-5555-4555-8555-555555555502',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3100),
          'name', 'Cicilan motor',
          'amount', '850000',
          'day_of_month', 18,
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'remaining_count', 14,
          'loan_principal', '16000000',
          'loan_total_count', 24
        )
      )
    )->'applied'
  ),
  '["55555555-5555-4555-8555-555555555502"]'::jsonb,
  'recurring_rule with loan_principal 16000000, loan_total_count 24, remaining_count 14 succeeds'
);

-- 19-20. Updating recurring_rule with both loan columns null clears them (not coalesced).
select is(
  (
    select public.apply_changes(
      'recurring_rules',
      jsonb_build_array(
        jsonb_build_object(
          'id', '55555555-5555-4555-8555-555555555502',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-3000),
          'name', 'Cicilan motor',
          'amount', '850000',
          'day_of_month', 18,
          'wallet_id', '33333333-3333-4333-8333-333333333301',
          'remaining_count', 14,
          'loan_principal', null,
          'loan_total_count', null
        )
      )
    )->'applied'
  ),
  '["55555555-5555-4555-8555-555555555502"]'::jsonb,
  'recurring_rule update clearing loan columns applies cleanly'
);
select ok(
  (
    select loan_principal is null and loan_total_count is null
    from public.recurring_rules
    where id = '55555555-5555-4555-8555-555555555502'
  ),
  'recurring_rule update with null loan columns clears them'
);

-- 21. authenticated calling remove_member is denied permission.
select throws_ok(
  $$
    select public.remove_member(
      '22222222-2222-4222-8222-222222222201',
      '11111111-1111-4111-8111-111111111102'
    );
  $$,
  '42501',
  null,
  'authenticated calling remove_member raises permission denied'
);

-- 22-25. Household B cannot select, insert, update, or delete household A debts.
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111103', true);
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111103","role":"authenticated"}', true);

select is(
  (select count(*)::int from public.debts where household_id = '22222222-2222-4222-8222-222222222201'),
  0,
  'household B cannot select household A debts'
);
select throws_ok(
  $$
    insert into public.debts (id, household_id, hlc, name, direction)
    values (
      '66666666-6666-4666-8666-666666666699',
      '22222222-2222-4222-8222-222222222201',
      pg_temp.make_hlc(-2900),
      'Evil',
      'owe'
    );
  $$,
  '42501',
  null,
  'household B cannot insert into household A debts'
);
select is(
  pg_temp.exec_row_count($$
    update public.debts
    set name = 'Hacked'
    where id = '66666666-6666-4666-8666-666666666601'
  $$),
  0,
  'household B cannot update household A debts'
);
select is(
  pg_temp.exec_row_count($$
    delete from public.debts
    where id = '66666666-6666-4666-8666-666666666601'
  $$),
  0,
  'no delete policy on debts'
);

-- 26-29. remove_member executed as service_role: LAST_ADMIN, NOT_IN_HOUSEHOLD, valid removal, and repeat NOT_IN_HOUSEHOLD.
reset role;
set local role service_role;

select throws_ok(
  $$
    select public.remove_member(
      '22222222-2222-4222-8222-222222222201',
      '11111111-1111-4111-8111-111111111101'
    );
  $$,
  'P0001',
  'LAST_ADMIN',
  'remove_member rejects removing the sole active admin with LAST_ADMIN'
);
select throws_ok(
  $$
    select public.remove_member(
      '22222222-2222-4222-8222-222222222201',
      '11111111-1111-4111-8111-111111111103'
    );
  $$,
  'P0001',
  'NOT_IN_HOUSEHOLD',
  'remove_member rejects non-member with NOT_IN_HOUSEHOLD'
);
select lives_ok(
  $$
    select public.remove_member(
      '22222222-2222-4222-8222-222222222201',
      '11111111-1111-4111-8111-111111111102'
    );
  $$,
  'service_role removes active member cleanly'
);
select throws_ok(
  $$
    select public.remove_member(
      '22222222-2222-4222-8222-222222222201',
      '11111111-1111-4111-8111-111111111102'
    );
  $$,
  'P0001',
  'NOT_IN_HOUSEHOLD',
  'remove_member rejects already-removed member with NOT_IN_HOUSEHOLD'
);

-- 30. audit_log accepts action = member_removed.
select lives_ok(
  $$
    insert into public.audit_log (household_id, table_name, row_id, action, changed_by)
    values (
      '22222222-2222-4222-8222-222222222201',
      'household_members',
      '11111111-1111-4111-8111-111111111102',
      'member_removed',
      '11111111-1111-4111-8111-111111111101'
    );
  $$,
  'audit_log allows member_removed action'
);

-- 31-37. Removed member (member_a): is_member false, blocked from transactions/debts/apply_changes, can see own removed_at row only.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111102', true);
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111102","role":"authenticated"}', true);

select is(
  public.is_member('22222222-2222-4222-8222-222222222201'),
  false,
  'is_member is false for removed member'
);
select is(
  (select count(*)::int from public.transactions where household_id = '22222222-2222-4222-8222-222222222201'),
  0,
  'removed member cannot select household transactions'
);
select is(
  (select count(*)::int from public.debts where household_id = '22222222-2222-4222-8222-222222222201'),
  0,
  'removed member cannot select household debts'
);
select throws_ok(
  $$
    select public.apply_changes(
      'debts',
      jsonb_build_array(
        jsonb_build_object(
          'id', '66666666-6666-4666-8666-666666666688',
          'household_id', '22222222-2222-4222-8222-222222222201',
          'hlc', pg_temp.make_hlc(-2500),
          'name', 'Blocked',
          'direction', 'owe'
        )
      )
    );
  $$,
  'P0001',
  'NOT_MEMBER',
  'removed member fails apply_changes with NOT_MEMBER'
);
select is(
  (select count(*)::int from public.household_members where household_id = '22222222-2222-4222-8222-222222222201'),
  1,
  'removed member can only select own household_members row (not other members)'
);
select ok(
  (select removed_at is not null from public.household_members where user_id = '11111111-1111-4111-8111-111111111102'),
  'removed member sees own removed_at timestamp for loadHousehold detection'
);
select is(
  (select count(*)::int from public.households where id = '22222222-2222-4222-8222-222222222201'),
  0,
  'removed member cannot select households row'
);

-- 38-40. Active admin_a still sees removed member row (for display_name on old transactions) and is_member/is_admin remain true.
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111101', true);
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111101","role":"authenticated"}', true);

select is(
  public.is_admin('22222222-2222-4222-8222-222222222201'),
  true,
  'active admin still passes is_admin'
);
select is(
  (select count(*)::int from public.household_members where household_id = '22222222-2222-4222-8222-222222222201'),
  2,
  'active member still sees removed member row in household_members'
);
select is(
  (select display_name from public.household_members where user_id = '11111111-1111-4111-8111-111111111102'),
  'Rina',
  'removed member display_name remains readable for historical transactions'
);

-- 41. Cross-household transactions.debt_id FK fails when checked immediately.
reset role;
insert into public.debts (id, household_id, hlc, server_seq, name, direction) values
  ('66666666-6666-4666-8666-666666666699', '22222222-2222-4222-8222-222222222202', pg_temp.make_hlc(-2400), 1, 'Utang B', 'owe');

select throws_ok(
  $$
    set constraints public.transactions_household_debt_fkey immediate;
    insert into public.transactions (id, household_id, hlc, server_seq, kind, occurred_on, wallet_id, amount, note, debt_id)
    values (
      '77777777-7777-4777-8777-777777777799',
      '22222222-2222-4222-8222-222222222201',
      pg_temp.make_hlc(-2390),
      99,
      'adjustment',
      '2026-12-08',
      '33333333-3333-4333-8333-333333333301',
      100000,
      'Cross-tenant debt link',
      '66666666-6666-4666-8666-666666666699'
    );
  $$,
  '23503',
  null,
  'transactions.debt_id rejects cross-household debt reference'
);

-- 42. All deferred constraints remain valid across the whole test transaction.
select lives_ok(
  $$set constraints all immediate$$,
  'all deferred constraints hold at end of test'
);

select * from finish();
rollback;
