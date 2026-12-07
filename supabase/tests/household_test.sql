begin;
select plan(38);

-- Metadata and privilege checks for household RPC functions.
select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.create_household(text, text)')
      and prorettype = 'uuid'::regtype
      and prosecdef = true
      and proconfig @> array['search_path=public, auth']
  ),
  'create_household(text, text) is security definer returning uuid with search_path=public, auth'
);

select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.add_member(uuid, text, text)')
      and prorettype = 'uuid'::regtype
      and prosecdef = true
      and proconfig @> array['search_path=public, auth']
  ),
  'add_member(uuid, text, text) is security definer returning uuid with search_path=public, auth'
);

select is(
  has_function_privilege('anon', 'public.create_household(text, text)', 'execute'),
  false,
  'anon cannot execute create_household'
);
select is(
  has_function_privilege('anon', 'public.add_member(uuid, text, text)', 'execute'),
  false,
  'anon cannot execute add_member'
);
select is(
  has_function_privilege('public', 'public.create_household(text, text)', 'execute'),
  false,
  'public cannot execute create_household'
);
select is(
  has_function_privilege('public', 'public.add_member(uuid, text, text)', 'execute'),
  false,
  'public cannot execute add_member'
);
select is(
  has_function_privilege('authenticated', 'public.create_household(text, text)', 'execute'),
  true,
  'authenticated can execute create_household'
);
select is(
  has_function_privilege('authenticated', 'public.add_member(uuid, text, text)', 'execute'),
  true,
  'authenticated can execute add_member'
);

-- Seed test users in auth.users (including one soft-deleted account).
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, deleted_at
) values
  (
    '10000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'suami@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), null
  ),
  (
    '10000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'istri@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), null
  ),
  (
    '10000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'lain@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), null
  ),
  (
    '10000000-0000-0000-0000-000000000004',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'budi@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), null
  ),
  (
    '10000000-0000-0000-0000-000000000005',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'dihapus@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), now()
  );

-- Anonymous role calls must fail via REVOKE.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select public.create_household('Rumah Anon', 'Anon')$$,
  '42501',
  null,
  'anon role is rejected when calling create_household'
);
select throws_ok(
  $$select public.add_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, 'istri@contoh.id', 'Istri')$$,
  '42501',
  null,
  'anon role is rejected when calling add_member'
);

-- Authenticated role without sub claim (auth.uid() is null) must also be rejected.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', '', true);

select throws_ok(
  $$select public.create_household('Rumah Tanpa Sub', 'Anon')$$,
  '42501',
  'UNAUTHENTICATED',
  'caller without sub claim is rejected on create_household'
);
select throws_ok(
  $$select public.add_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, 'istri@contoh.id', 'Istri')$$,
  '42501',
  'UNAUTHENTICATED',
  'caller without sub claim is rejected on add_member'
);

-- Switch to authenticated husband.
select set_config(
  'request.jwt.claims',
  '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}',
  true
);

-- Input name validation on create_household.
select throws_ok(
  $$select public.create_household('', 'Suami')$$,
  'P0001',
  'INVALID_NAME',
  'create_household rejects empty household name'
);
select throws_ok(
  $$select public.create_household('   ', 'Suami')$$,
  'P0001',
  'INVALID_NAME',
  'create_household rejects whitespace-only household name'
);
select throws_ok(
  $$select public.create_household(null, 'Suami')$$,
  'P0001',
  'INVALID_NAME',
  'create_household rejects null household name'
);

-- Happy path: husband creates household A.
select lives_ok(
  $$select set_config(
    'test.household_a',
    public.create_household('  Keluarga Kami  ', '  Suami  ')::text,
    true
  )$$,
  'create_household succeeds for authenticated user without existing membership'
);

select isnt(
  nullif(current_setting('test.household_a', true), '')::uuid,
  null,
  'create_household returns a non-null household uuid'
);

select is(
  (select name from public.households where id = current_setting('test.household_a')::uuid),
  'Keluarga Kami',
  'created household stores trimmed name and is readable via RLS'
);

select is(
  (
    select role || ':' || display_name
    from public.household_members
    where household_id = current_setting('test.household_a')::uuid
      and user_id = '10000000-0000-0000-0000-000000000001'::uuid
  ),
  'admin:Suami',
  'create_household inserts caller as admin with trimmed display_name'
);

-- Calling create_household a second time fails with ALREADY_IN_HOUSEHOLD.
select throws_ok(
  $$select public.create_household('Keluarga Kedua', 'Suami')$$,
  'P0001',
  'ALREADY_IN_HOUSEHOLD',
  'second create_household call raises ALREADY_IN_HOUSEHOLD'
);

select is(
  (select count(*)::int from public.households),
  1,
  'failed second create_household leaves only the first household'
);

-- Case-insensitive and trimmed email lookup in add_member.
select is(
  public.add_member(current_setting('test.household_a')::uuid, '  Istri@Contoh.ID  ', '  Istri  '),
  '10000000-0000-0000-0000-000000000002'::uuid,
  'add_member finds istri@contoh.id using Istri@Contoh.ID and returns user_id'
);

select is(
  (
    select role || ':' || display_name
    from public.household_members
    where household_id = current_setting('test.household_a')::uuid
      and user_id = '10000000-0000-0000-0000-000000000002'::uuid
  ),
  'member:Istri',
  'add_member inserts target user with role member and trimmed display_name'
);

-- Switch to wife (regular member) and verify RLS + NOT_ADMIN on add_member.
select set_config(
  'request.jwt.claims',
  '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}',
  true
);

select is(
  (select name from public.households where id = current_setting('test.household_a')::uuid),
  'Keluarga Kami',
  'added member can read household via RLS'
);

select is(
  (select count(*)::int from public.household_members where household_id = current_setting('test.household_a')::uuid),
  2,
  'added member sees both household members via RLS'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'budi@contoh.id', 'Budi')$$,
  'P0001',
  'NOT_ADMIN',
  'regular member calling add_member raises NOT_ADMIN'
);

-- Create household B as lain@contoh.id to verify cross-household admin isolation.
select set_config(
  'request.jwt.claims',
  '{"sub":"10000000-0000-0000-0000-000000000003","role":"authenticated"}',
  true
);

select lives_ok(
  $$select set_config(
    'test.household_b',
    public.create_household('Keluarga Lain', '')::text,
    true
  )$$,
  'second user can create separate household B with empty display_name'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'budi@contoh.id', 'Budi')$$,
  'P0001',
  'NOT_ADMIN',
  'admin of household B cannot add member to household A'
);

-- Non-admin must receive NOT_ADMIN even for unknown emails so add_member cannot enumerate auth.users.
select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'tidakada@contoh.id', 'Siapa')$$,
  'P0001',
  'NOT_ADMIN',
  'non-admin of household A gets NOT_ADMIN before email lookup'
);

-- Switch back to husband (admin of household A) for remaining error paths.
select set_config(
  'request.jwt.claims',
  '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}',
  true
);

select throws_ok(
  $$select public.add_member('99999999-9999-9999-9999-999999999999'::uuid, 'budi@contoh.id', 'Budi')$$,
  'P0001',
  'NOT_ADMIN',
  'add_member on unknown household id raises NOT_ADMIN'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'tidakada@contoh.id', 'Siapa')$$,
  'P0001',
  'USER_NOT_FOUND',
  'unknown email raises USER_NOT_FOUND'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, '   ', 'Kosong')$$,
  'P0001',
  'USER_NOT_FOUND',
  'blank email raises USER_NOT_FOUND'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'dihapus@contoh.id', 'Terhapus')$$,
  'P0001',
  'USER_NOT_FOUND',
  'soft-deleted auth user email raises USER_NOT_FOUND'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'istri@contoh.id', 'Istri Lagi')$$,
  'P0001',
  'ALREADY_IN_HOUSEHOLD',
  'adding user already in same household raises ALREADY_IN_HOUSEHOLD'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'suami@contoh.id', 'Suami Lagi')$$,
  'P0001',
  'ALREADY_IN_HOUSEHOLD',
  'admin adding self raises ALREADY_IN_HOUSEHOLD'
);

select throws_ok(
  $$select public.add_member(current_setting('test.household_a')::uuid, 'lain@contoh.id', 'Orang Lain')$$,
  'P0001',
  'ALREADY_IN_HOUSEHOLD',
  'adding user already in another household raises ALREADY_IN_HOUSEHOLD'
);

-- Verify empty/null display_name is allowed for add_member (column defaults to '').
select set_config(
  'request.jwt.claims',
  '{"sub":"10000000-0000-0000-0000-000000000003","role":"authenticated"}',
  true
);

select is(
  public.add_member(current_setting('test.household_b')::uuid, 'budi@contoh.id', null),
  '10000000-0000-0000-0000-000000000004'::uuid,
  'add_member allows null display_name and returns target user_id'
);

select is(
  (
    select role || ':' || display_name
    from public.household_members
    where household_id = current_setting('test.household_b')::uuid
      and user_id = '10000000-0000-0000-0000-000000000004'::uuid
  ),
  'member:',
  'add_member coerces null display_name to empty string'
);

select * from finish();
rollback;
