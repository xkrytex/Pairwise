begin;
select plan(25);

-- Helper to capture affected row counts under the active RLS role.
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

grant execute on function pg_temp.exec_row_count(text) to authenticated;

-- Privilege checks for SECURITY DEFINER functions in public.
select ok(
  not has_function_privilege('anon', 'public.is_member(uuid)', 'execute'),
  'anon cannot execute public.is_member(uuid)'
);
select ok(
  not has_function_privilege('public', 'public.is_member(uuid)', 'execute'),
  'public cannot execute public.is_member(uuid)'
);
select ok(
  has_function_privilege('authenticated', 'public.is_member(uuid)', 'execute'),
  'authenticated can execute public.is_member(uuid)'
);
select ok(
  has_function_privilege('service_role', 'public.is_member(uuid)', 'execute'),
  'service_role can execute public.is_member(uuid)'
);

select ok(
  not has_function_privilege('anon', 'public.is_admin(uuid)', 'execute'),
  'anon cannot execute public.is_admin(uuid)'
);
select ok(
  not has_function_privilege('public', 'public.is_admin(uuid)', 'execute'),
  'public cannot execute public.is_admin(uuid)'
);
select ok(
  has_function_privilege('authenticated', 'public.is_admin(uuid)', 'execute'),
  'authenticated can execute public.is_admin(uuid)'
);
select ok(
  has_function_privilege('service_role', 'public.is_admin(uuid)', 'execute'),
  'service_role can execute public.is_admin(uuid)'
);

select ok(
  not has_function_privilege('anon', 'public.audit_after_write()', 'execute'),
  'anon cannot execute public.audit_after_write()'
);
select ok(
  not has_function_privilege('public', 'public.audit_after_write()', 'execute'),
  'public cannot execute public.audit_after_write()'
);
select ok(
  not has_function_privilege('authenticated', 'public.audit_after_write()', 'execute'),
  'authenticated cannot execute public.audit_after_write()'
);

-- Seed test users, two households, and wallets.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    'e1111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'admin-hardening@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'e2222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'member-hardening@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'e3333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'other-hardening@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

insert into public.households (id, name) values
  ('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Rumah Hardening A'),
  ('ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Rumah Hardening B');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'e1111111-1111-1111-1111-111111111111', 'admin', 'Admin A'),
  ('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'e2222222-2222-2222-2222-222222222222', 'member', 'Member A'),
  ('ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'e3333333-3333-3333-3333-333333333333', 'admin', 'Admin B');

insert into public.wallets (id, household_id, hlc, name, kind) values
  ('eaaa0001-0000-0000-0000-000000000001', 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '001765100000000-00000-seed', 'Dompet Hardening A', 'cash'),
  ('ebbb0001-0000-0000-0000-000000000001', 'ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '001765100000000-00000-seed', 'Dompet Hardening B', 'bank');

-- Runtime anon execution must fail with insufficient_privilege (42501).
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select public.is_member('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid)$$,
  '42501',
  null,
  'anon role raises 42501 when calling is_member'
);
select throws_ok(
  $$select public.is_admin('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid)$$,
  '42501',
  null,
  'anon role raises 42501 when calling is_admin'
);

-- audit_log.action check constraint checks as postgres.
reset role;
select set_config('request.jwt.claims', '', true);

select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'household_members',
      'e2222222-2222-2222-2222-222222222222',
      'member_added',
      '{"display_name":"Member A"}'::jsonb,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  'audit_log allows action = member_added'
);
select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'household_members',
      'e2222222-2222-2222-2222-222222222222',
      'password_reset',
      null,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  'audit_log allows action = password_reset'
);
select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'eaaa0001-0000-0000-0000-000000000001',
      'insert',
      '{"name":"Dompet Hardening A"}'::jsonb,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  'audit_log still allows action = insert'
);
select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, old_data, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'eaaa0001-0000-0000-0000-000000000001',
      'update',
      '{"name":"Dompet Hardening A"}'::jsonb,
      '{"name":"Dompet Hardening A1"}'::jsonb,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  'audit_log still allows action = update'
);
select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'eaaa0001-0000-0000-0000-000000000001',
      'rejected',
      '{"name":"Stale"}'::jsonb,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  'audit_log still allows action = rejected'
);
select throws_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'household_members',
      'e2222222-2222-2222-2222-222222222222',
      'deleted',
      null,
      'e1111111-1111-1111-1111-111111111111'
    )$$,
  '23514',
  null,
  'audit_log rejects unknown action with check_violation (23514)'
);

-- Existing RLS policies and triggers still work for authenticated members and admins.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"e2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);

select is(
  (select count(*)::int from public.wallets where household_id = 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  1,
  'authenticated member can select own household wallet via is_member'
);
select is(
  (select count(*)::int from public.wallets where household_id = 'ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'authenticated member sees 0 wallets of another household via is_member'
);
select lives_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values (
      'eaaa0001-0000-0000-0000-000000000002',
      'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      '001765100000001-00000-a',
      'Dompet Trigger',
      'ewallet'
    )$$,
  'authenticated wallet insert fires audit_after_write trigger even without direct execute privilege'
);
select ok(
  exists (
    select 1 from public.audit_log
    where household_id = 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and table_name = 'wallets'
      and row_id = 'eaaa0001-0000-0000-0000-000000000002'
      and action = 'insert'
  ),
  'wallets_audit_after_write recorded audit_log entry for authenticated insert'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"e1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);
select is(
  pg_temp.exec_row_count(
    $$update public.households set name = 'Rumah Hardening A2' where id = 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$
  ),
  1,
  'authenticated admin can update own household via is_admin'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"e2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);
select is(
  pg_temp.exec_row_count(
    $$update public.households set name = 'Hacked' where id = 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$
  ),
  0,
  'authenticated non-admin member updates 0 households via is_admin'
);

reset role;
select set_config('request.jwt.claims', '', true);

select * from finish();
rollback;
