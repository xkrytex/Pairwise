begin;
select plan(74);

-- Test helper to capture affected row counts under the active RLS role.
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

grant execute on function pg_temp.exec_row_count(text) to authenticated, anon;

-- Metadata assertions: RLS enabled and helper function security attributes.
select is(
  (select relrowsecurity from pg_class where oid = 'public.households'::regclass),
  true,
  'RLS is enabled on households'
);
select is(
  (select relrowsecurity from pg_class where oid = 'public.household_members'::regclass),
  true,
  'RLS is enabled on household_members'
);
select is(
  (select relrowsecurity from pg_class where oid = 'public.wallets'::regclass),
  true,
  'RLS is enabled on wallets'
);
select is(
  (select relrowsecurity from pg_class where oid = 'public.categories'::regclass),
  true,
  'RLS is enabled on categories'
);
select is(
  (select relrowsecurity from pg_class where oid = 'public.transactions'::regclass),
  true,
  'RLS is enabled on transactions'
);

select ok(
  exists (
    select 1 from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'is_member'
      and prosecdef = true
      and provolatile = 's'
      and proconfig @> array['search_path=public']
  ),
  'is_member is security definer, stable, with search_path=public'
);

select ok(
  exists (
    select 1 from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'is_admin'
      and prosecdef = true
      and provolatile = 's'
      and proconfig @> array['search_path=public']
  ),
  'is_admin is security definer, stable, with search_path=public'
);

select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = 'public.wallets'::regclass
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'wallets has composite index on (household_id, server_seq)'
);

select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = 'public.categories'::regclass
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'categories has composite index on (household_id, server_seq)'
);

select ok(
  exists (
    select 1
    from pg_index i
    join pg_attribute a1 on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_attribute a2 on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = 'public.transactions'::regclass
      and a1.attname = 'household_id'
      and a2.attname = 'server_seq'
  ),
  'transactions has composite index on (household_id, server_seq)'
);

-- Seed test users, two households (A and B), and one wallet/category/transaction each.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    '11111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'a@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    '22222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'b@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    '33333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'outsider@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    '44444444-4444-4444-4444-444444444444',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'amember@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

insert into public.households (id, name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Household A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Household B');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'admin', 'Admin A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 'admin', 'Admin B');

insert into public.wallets (id, household_id, hlc, name, kind) values
  ('aaaa0001-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000000-00000-seed', 'Dompet A', 'cash'),
  ('bbbb0001-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000000-00000-seed', 'Dompet B', 'bank');

insert into public.categories (id, household_id, hlc, name, kind) values
  ('aaaa0002-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000000-00000-seed', 'Makan A', 'expense'),
  ('bbbb0002-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000000-00000-seed', 'Gaji B', 'income');

insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, category_id) values
  (
    'aaaa0003-0000-0000-0000-000000000001',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    '001765100000000-00000-seed',
    'expense',
    '2026-12-07',
    'aaaa0001-0000-0000-0000-000000000001',
    25000,
    'aaaa0002-0000-0000-0000-000000000001'
  ),
  (
    'bbbb0003-0000-0000-0000-000000000001',
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    '001765100000000-00000-seed',
    'income',
    '2026-12-07',
    'bbbb0001-0000-0000-0000-000000000001',
    5000000,
    'bbbb0002-0000-0000-0000-000000000001'
  );

-- Switch to authenticated member A.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

-- Read isolation for member A.
select is(
  (select count(*)::int from public.wallets where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'member A sees 1 wallet in household A'
);
select is(
  (select count(*)::int from public.wallets where household_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'member A sees 0 wallets in household B'
);
select is(
  (select count(*)::int from public.categories where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'member A sees 1 category in household A'
);
select is(
  (select count(*)::int from public.categories where household_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'member A sees 0 categories in household B'
);
select is(
  (select count(*)::int from public.transactions where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'member A sees 1 transaction in household A'
);
select is(
  (select count(*)::int from public.transactions where household_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'member A sees 0 transactions in household B'
);
select is(
  (select count(*)::int from public.households where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'member A sees household A'
);
select is(
  (select count(*)::int from public.households where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'member A sees 0 households for B'
);
select is(
  (select count(*)::int from public.household_members where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'member A sees household_members for A'
);
select is(
  (select count(*)::int from public.household_members where household_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'member A sees 0 household_members for B'
);

-- Cross-household insert rejections.
select throws_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('bbbb0001-0000-0000-0000-000000000099', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000001-00000-a', 'Hack', 'cash')$$,
  '42501',
  null,
  'member A fails to insert wallet for household B'
);
select throws_ok(
  $$insert into public.categories (id, household_id, hlc, name, kind)
    values ('bbbb0002-0000-0000-0000-000000000099', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000001-00000-a', 'Hack', 'expense')$$,
  '42501',
  null,
  'member A fails to insert category for household B'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('bbbb0003-0000-0000-0000-000000000099', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000001-00000-a', 'expense', '2026-12-07', 'bbbb0001-0000-0000-0000-000000000001', 1000)$$,
  '42501',
  null,
  'member A fails to insert transaction for household B'
);

-- Cross-household update/delete affect 0 rows; own delete also blocked (soft-delete only).
select is(
  pg_temp.exec_row_count($$update public.wallets set name = 'Hacked' where id = 'bbbb0001-0000-0000-0000-000000000001'$$),
  0,
  'member A updates 0 rows on wallet B'
);
select is(
  pg_temp.exec_row_count($$update public.categories set name = 'Hacked' where id = 'bbbb0002-0000-0000-0000-000000000001'$$),
  0,
  'member A updates 0 rows on category B'
);
select is(
  pg_temp.exec_row_count($$update public.transactions set amount = 999 where id = 'bbbb0003-0000-0000-0000-000000000001'$$),
  0,
  'member A updates 0 rows on transaction B'
);
select throws_ok(
  $$update public.wallets set household_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' where id = 'aaaa0001-0000-0000-0000-000000000001'$$,
  '42501',
  null,
  'member A cannot reassign wallet A to household B'
);

select is(
  pg_temp.exec_row_count($$delete from public.wallets where id = 'bbbb0001-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 rows on wallet B'
);
select is(
  pg_temp.exec_row_count($$delete from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 rows on wallet A (no DELETE policy)'
);
select is(
  pg_temp.exec_row_count($$delete from public.categories where id = 'aaaa0002-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 rows on category A (no DELETE policy)'
);
select is(
  pg_temp.exec_row_count($$delete from public.transactions where id = 'aaaa0003-0000-0000-0000-000000000001'$$),
  0,
  'member A deletes 0 rows on transaction A (no DELETE policy)'
);

-- household_members writes rejected; households update limited to admins of that household.
select throws_ok(
  $$insert into public.household_members (household_id, user_id, role, display_name)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-3333-3333-333333333333', 'member', 'Sneaky')$$,
  '42501',
  null,
  'member A cannot directly insert into household_members'
);
select is(
  pg_temp.exec_row_count($$delete from public.household_members where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$),
  0,
  'member A cannot directly delete from household_members'
);
select is(
  pg_temp.exec_row_count($$update public.households set name = 'Household A Updated' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$),
  1,
  'admin A can update own household'
);
select is(
  pg_temp.exec_row_count($$update public.households set name = 'Hacked B' where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$),
  0,
  'admin A updates 0 rows on household B'
);

-- Add a regular member to A and verify non-admin cannot update households.
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.household_members (household_id, user_id, role, display_name)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '44444444-4444-4444-4444-444444444444', 'member', 'Member A2');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}',
  true
);
select is(
  pg_temp.exec_row_count($$update public.households set name = 'NonAdmin Edit' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$),
  0,
  'non-admin member updates 0 rows on own household'
);

-- Unregistered user sees 0 rows across all tables and cannot insert.
select set_config(
  'request.jwt.claims',
  '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}',
  true
);
select is((select count(*)::int from public.households), 0, 'unregistered user sees 0 households');
select is((select count(*)::int from public.household_members), 0, 'unregistered user sees 0 household_members');
select is((select count(*)::int from public.wallets), 0, 'unregistered user sees 0 wallets');
select is((select count(*)::int from public.categories), 0, 'unregistered user sees 0 categories');
select is((select count(*)::int from public.transactions), 0, 'unregistered user sees 0 transactions');
select throws_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('aaaa0001-0000-0000-0000-000000000099', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000001-00000-out', 'Hack', 'cash')$$,
  '42501',
  null,
  'unregistered user cannot insert wallet into household A'
);

-- Trigger behavior: server_seq monotonic increase, updated_by forced to auth.uid(), created_at coalesce.
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

insert into public.wallets (id, household_id, hlc, updated_by, server_seq, created_at, name, kind)
values (
  'aaaa0001-0000-0000-0000-000000000002',
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  '001765100000010-00000-a',
  '22222222-2222-2222-2222-222222222222',
  1,
  null,
  'BCA',
  'bank'
);

select ok(
  (select server_seq from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002')
    > (select server_seq from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000001'),
  'server_seq increases on subsequent wallet insert'
);
select is(
  (select updated_by from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002'),
  '11111111-1111-1111-1111-111111111111'::uuid,
  'updated_by is forced to auth.uid() on insert'
);
select isnt(
  (select created_at from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002'),
  null,
  'created_at defaults via coalesce even when client passes NULL'
);

insert into public.categories (id, household_id, hlc, updated_by, server_seq, name, kind)
values (
  'aaaa0002-0000-0000-0000-000000000002',
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  '001765100000011-00000-a',
  '22222222-2222-2222-2222-222222222222',
  1,
  'Transport',
  'expense'
);

select ok(
  (select server_seq from public.categories where id = 'aaaa0002-0000-0000-0000-000000000002')
    > (select server_seq from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002'),
  'server_seq increases across synced tables on insert'
);

update public.wallets
set name = 'BCA Utama',
    updated_by = '22222222-2222-2222-2222-222222222222',
    server_seq = 1
where id = 'aaaa0001-0000-0000-0000-000000000002';

select ok(
  (select server_seq from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002')
    > (select server_seq from public.categories where id = 'aaaa0002-0000-0000-0000-000000000002'),
  'server_seq increases on wallet update'
);
select is(
  (select updated_by from public.wallets where id = 'aaaa0001-0000-0000-0000-000000000002'),
  '11111111-1111-1111-1111-111111111111'::uuid,
  'updated_by is forced to auth.uid() on update'
);

-- Check constraints on transactions.
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, to_wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000010', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000020-00000-a', 'transfer', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', null, 50000)$$,
  '23514',
  null,
  'transfer with null to_wallet_id is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, to_wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000011', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000021-00000-a', 'transfer', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 'aaaa0001-0000-0000-0000-000000000001', 50000)$$,
  '23514',
  null,
  'transfer to the same wallet is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000012', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000022-00000-a', 'expense', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 0)$$,
  '23514',
  null,
  'expense with amount 0 is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000013', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000023-00000-a', 'income', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', -100)$$,
  '23514',
  null,
  'income with negative amount is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000014', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000024-00000-a', 'adjustment', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 0)$$,
  '23514',
  null,
  'adjustment with amount 0 is rejected'
);
select lives_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000015', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000025-00000-a', 'adjustment', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', -5000)$$,
  'adjustment with negative non-zero amount is allowed'
);
select lives_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, to_wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000016', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000026-00000-a', 'transfer', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 'aaaa0001-0000-0000-0000-000000000002', 50000)$$,
  'transfer to distinct wallet with positive amount is allowed'
);
select throws_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('aaaa0001-0000-0000-0000-000000000098', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000027-00000-a', '', 'cash')$$,
  '23514',
  null,
  'wallet with empty name is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, note)
    values ('aaaa0003-0000-0000-0000-000000000017', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000028-00000-a', 'expense', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 1000, repeat('x', 501))$$,
  '23514',
  null,
  'transaction note over 500 chars is rejected'
);

-- Transactions trigger also sets server_seq and updated_by.
select ok(
  (select server_seq from public.transactions where id = 'aaaa0003-0000-0000-0000-000000000015') > 0
  and (select updated_by from public.transactions where id = 'aaaa0003-0000-0000-0000-000000000015') = '11111111-1111-1111-1111-111111111111'::uuid,
  'transactions trigger sets server_seq and updated_by'
);

-- Deferrable FKs allow out-of-order inserts within the same transaction.
select lives_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000020', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000030-00000-a', 'expense', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000030', 15000)$$,
  'transaction referencing future wallet does not fail immediately'
);
select lives_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values ('aaaa0001-0000-0000-0000-000000000030', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000031-00000-a', 'GoPay', 'ewallet')$$,
  'referenced wallet inserted afterwards satisfies deferred FK'
);
select lives_ok(
  $$insert into public.categories (id, household_id, hlc, name, kind, parent_id)
    values ('aaaa0002-0000-0000-0000-000000000031', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000032-00000-a', 'Kopi', 'expense', 'aaaa0002-0000-0000-0000-000000000030')$$,
  'child category referencing future parent_id does not fail immediately'
);
select lives_ok(
  $$insert into public.categories (id, household_id, hlc, name, kind)
    values ('aaaa0002-0000-0000-0000-000000000030', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000033-00000-a', 'Jajan', 'expense')$$,
  'parent category inserted afterwards satisfies deferred FK'
);

-- Verify deferred constraints explicitly before member removal.
set constraints all immediate;
select is(
  (select count(*)::int from public.transactions where id = 'aaaa0003-0000-0000-0000-000000000020'),
  1,
  'deferred FK transaction survives immediate check once wallet exists'
);

-- Cross-household FK references must fail even when household_id passes RLS.
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000091', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000040-00000-a', 'expense', '2026-12-07', 'bbbb0001-0000-0000-0000-000000000001', 1000)$$,
  '23503',
  null,
  'cross-household wallet_id reference is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, to_wallet_id, amount)
    values ('aaaa0003-0000-0000-0000-000000000092', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000041-00000-a', 'transfer', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 'bbbb0001-0000-0000-0000-000000000001', 1000)$$,
  '23503',
  null,
  'cross-household to_wallet_id reference is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, category_id)
    values ('aaaa0003-0000-0000-0000-000000000093', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000042-00000-a', 'expense', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 1000, 'bbbb0002-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'cross-household category_id reference is rejected'
);
select throws_ok(
  $$insert into public.transactions (id, household_id, hlc, kind, occurred_on, wallet_id, amount, parent_id)
    values ('aaaa0003-0000-0000-0000-000000000094', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000043-00000-a', 'expense', '2026-12-07', 'aaaa0001-0000-0000-0000-000000000001', 1000, 'bbbb0003-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'cross-household transaction parent_id reference is rejected'
);
select throws_ok(
  $$insert into public.categories (id, household_id, hlc, name, kind, parent_id)
    values ('aaaa0002-0000-0000-0000-000000000095', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000044-00000-a', 'Sub B', 'expense', 'bbbb0002-0000-0000-0000-000000000001')$$,
  '23503',
  null,
  'cross-household category parent_id reference is rejected'
);
set constraints all deferred;

-- Focus check 5: removing member A from household_members immediately revokes all reads.
reset role;
select set_config('request.jwt.claims', '', true);
delete from public.household_members
where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  and user_id = '11111111-1111-1111-1111-111111111111';

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select is((select count(*)::int from public.wallets), 0, 'removed member A sees 0 wallets');
select is((select count(*)::int from public.categories), 0, 'removed member A sees 0 categories');
select is((select count(*)::int from public.transactions), 0, 'removed member A sees 0 transactions');
select is((select count(*)::int from public.households), 0, 'removed member A sees 0 households');
select is((select count(*)::int from public.household_members), 0, 'removed member A sees 0 household_members');

-- Verify wallet B remained unmodified across all cross-household write attempts.
reset role;
select set_config('request.jwt.claims', '', true);
select is(
  (select name from public.wallets where id = 'bbbb0001-0000-0000-0000-000000000001'),
  'Dompet B',
  'wallet B remained intact'
);

select * from finish();
rollback;
