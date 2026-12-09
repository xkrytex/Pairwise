begin;
select plan(29);

-- Metadata and privilege checks for public.set_member_income and table constraints.
select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.set_member_income(uuid, uuid, text, bigint)')
      and prorettype = 'void'::regtype
      and prosecdef = true
      and proconfig @> array['search_path=public']
  ),
  'set_member_income(uuid, uuid, text, bigint) is security definer returning void with search_path=public'
);

select is(
  has_function_privilege('anon', 'public.set_member_income(uuid, uuid, text, bigint)', 'execute'),
  false,
  'anon cannot execute set_member_income'
);
select is(
  has_function_privilege('public', 'public.set_member_income(uuid, uuid, text, bigint)', 'execute'),
  false,
  'public cannot execute set_member_income'
);
select is(
  has_function_privilege('authenticated', 'public.set_member_income(uuid, uuid, text, bigint)', 'execute'),
  true,
  'authenticated can execute set_member_income'
);

select ok(
  exists (
    select 1
    from pg_constraint
    where conrelid = 'public.wallets'::regclass
      and conname = 'wallets_kind_check'
      and contype = 'c'
      and convalidated = true
  ),
  'wallets_kind_check exists and is validated'
);

select ok(
  exists (
    select 1
    from pg_constraint
    where conrelid = 'public.household_members'::regclass
      and conname = 'household_members_income_allowance_check'
      and contype = 'c'
      and convalidated = true
  ),
  'household_members_income_allowance_check exists and is validated'
);

-- Seed test users, two households, and existing members without specifying income columns.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    'f1111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'admin-profile@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'f2222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'member-profile@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'f3333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'other-profile@example.test', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

insert into public.households (id, name) values
  ('faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Rumah Profil A'),
  ('fbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Rumah Profil B');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'f1111111-1111-1111-1111-111111111111', 'admin', 'Admin A'),
  ('faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'f2222222-2222-2222-2222-222222222222', 'member', 'Member A'),
  ('fbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'f3333333-3333-3333-3333-333333333333', 'admin', 'Admin B');

-- Existing members default to income_kind = 'fixed' and monthly_allowance = null.
select is(
  (
    select string_agg(income_kind || ':' || coalesce(monthly_allowance::text, 'null'), ',' order by role)
    from public.household_members
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  ),
  'fixed:null,fixed:null',
  'default household_members rows start with income_kind = fixed and monthly_allowance = null'
);

-- Runtime anon call must fail with 42501.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null
  )$$,
  '42501',
  null,
  'anon role raises 42501 when calling set_member_income'
);

-- Authenticated role without sub claim (auth.uid() is null) must fail with 42501 UNAUTHENTICATED.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', '', true);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null
  )$$,
  '42501',
  'UNAUTHENTICATED',
  'authenticated caller without sub raises UNAUTHENTICATED'
);

-- Switch to regular member of household A.
select set_config(
  'request.jwt.claims',
  '{"sub":"f2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);

-- Member can insert a holding wallet and invalid kind is still rejected.
select lives_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values (
      'faaa0001-0000-0000-0000-000000000001',
      'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      '001765100000001-00000-a',
      'Penampung Gaji',
      'holding'
    )$$,
  'member can insert wallet with kind = holding'
);

select is(
  (select kind from public.wallets where id = 'faaa0001-0000-0000-0000-000000000001'),
  'holding',
  'inserted holding wallet retains kind = holding'
);

select throws_ok(
  $$insert into public.wallets (id, household_id, hlc, name, kind)
    values (
      'faaa0001-0000-0000-0000-000000000002',
      'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      '001765100000002-00000-a',
      'Dompet Aneh',
      'crypto'
    )$$,
  '23514',
  null,
  'wallets_kind_check still rejects unknown kind with 23514'
);

-- Member can update own income profile.
select lives_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    3500000
  )$$,
  'regular member can call set_member_income for self'
);

select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null')
    from public.household_members
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'f2222222-2222-2222-2222-222222222222'
  ),
  'irregular:3500000',
  'member income profile stores irregular and allowance'
);

-- Member cannot update another member's income profile.
select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f1111111-1111-1111-1111-111111111111'::uuid,
    'irregular',
    5000000
  )$$,
  '42501',
  'FORBIDDEN',
  'regular member calling set_member_income for another member raises 42501'
);

-- Switch to admin of household A.
select set_config(
  'request.jwt.claims',
  '{"sub":"f1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select lives_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f1111111-1111-1111-1111-111111111111'::uuid,
    'irregular',
    5000000
  )$$,
  'admin can call set_member_income for self'
);

select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null')
    from public.household_members
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'f1111111-1111-1111-1111-111111111111'
  ),
  'irregular:5000000',
  'admin income profile stores irregular and allowance'
);

select lives_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    4000000
  )$$,
  'admin can call set_member_income for another household member'
);

select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null')
    from public.household_members
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'f2222222-2222-2222-2222-222222222222'
  ),
  'irregular:4000000',
  'admin update changes member allowance'
);

select lives_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    9999999
  )$$,
  'admin can reset member to fixed even when non-null allowance is passed'
);

select is(
  (
    select income_kind || ':' || coalesce(monthly_allowance::text, 'null')
    from public.household_members
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'f2222222-2222-2222-2222-222222222222'
  ),
  'fixed:null',
  'fixed income_kind clears monthly_allowance to null'
);

-- Validation errors.
select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    null
  )$$,
  'P0001',
  'INVALID_ALLOWANCE',
  'irregular with null monthly_allowance raises P0001 INVALID_ALLOWANCE'
);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    0
  )$$,
  'P0001',
  'INVALID_ALLOWANCE',
  'irregular with zero monthly_allowance raises P0001 INVALID_ALLOWANCE'
);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'irregular',
    -100000
  )$$,
  'P0001',
  'INVALID_ALLOWANCE',
  'irregular with negative monthly_allowance raises P0001 INVALID_ALLOWANCE'
);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'daily',
    100000
  )$$,
  '22023',
  'INVALID_INCOME_KIND',
  'invalid income_kind raises 22023 INVALID_INCOME_KIND'
);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    null,
    null
  )$$,
  '22023',
  'INVALID_INCOME_KIND',
  'null income_kind raises 22023 INVALID_INCOME_KIND'
);

-- Switch to user from another household (admin of household B).
select set_config(
  'request.jwt.claims',
  '{"sub":"f3333333-3333-3333-3333-333333333333","role":"authenticated"}',
  true
);

select throws_ok(
  $$select public.set_member_income(
    'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null
  )$$,
  '42501',
  'FORBIDDEN',
  'user from another household calling set_member_income for household A raises 42501'
);

select throws_ok(
  $$select public.set_member_income(
    'fbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid,
    'f2222222-2222-2222-2222-222222222222'::uuid,
    'fixed',
    null
  )$$,
  '42501',
  'NOT_IN_HOUSEHOLD',
  'admin of household B calling set_member_income for member of household A raises 42501 NOT_IN_HOUSEHOLD'
);

-- Table-level check constraint enforcement as postgres.
reset role;
select set_config('request.jwt.claims', '', true);

select throws_ok(
  $$update public.household_members
    set income_kind = 'irregular', monthly_allowance = null
    where household_id = 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and user_id = 'f2222222-2222-2222-2222-222222222222'$$,
  '23514',
  null,
  'household_members_income_allowance_check rejects irregular with null allowance'
);

select * from finish();
rollback;
