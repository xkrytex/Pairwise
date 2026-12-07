begin;
select plan(73);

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

-- Metadata, security attributes, privileges, and realtime publication.
select is(
  (select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass),
  true,
  'RLS is enabled on audit_log'
);

select ok(
  exists (
    select 1
    from pg_proc
    where oid = to_regprocedure('public.apply_changes(text, jsonb)')
      and prorettype = 'jsonb'::regtype
      and prosecdef = false
      and proconfig @> array['search_path=public']
  ),
  'apply_changes(text, jsonb) is security invoker returning jsonb with search_path=public'
);

select ok(
  exists (
    select 1
    from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'audit_after_write'
      and prorettype = 'trigger'::regtype
      and prosecdef = true
      and proconfig @> array['search_path=public']
  ),
  'audit_after_write() is security definer returning trigger with search_path=public'
);

select is(
  has_function_privilege('anon', 'public.apply_changes(text, jsonb)', 'execute'),
  false,
  'anon cannot execute apply_changes'
);
select is(
  has_function_privilege('public', 'public.apply_changes(text, jsonb)', 'execute'),
  false,
  'public cannot execute apply_changes'
);
select is(
  has_function_privilege('authenticated', 'public.apply_changes(text, jsonb)', 'execute'),
  true,
  'authenticated can execute apply_changes'
);

select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wallets'
  ),
  'wallets is in supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'categories'
  ),
  'categories is in supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'transactions'
  ),
  'transactions is in supabase_realtime publication'
);
select ok(
  not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'audit_log'
  ),
  'audit_log is not in supabase_realtime publication'
);

-- Seed users, two households (A with husband+wife, B with admin B), and an outsider.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    'c1111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'suami.sync@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'c2222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'istri.sync@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'c3333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'adminb.sync@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  ),
  (
    'c4444444-4444-4444-4444-444444444444',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'outsider.sync@contoh.id', '',
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

insert into public.households (id, name) values
  ('caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Keluarga Sync A'),
  ('cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Keluarga Sync B');

insert into public.household_members (household_id, user_id, role, display_name) values
  ('caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'c1111111-1111-1111-1111-111111111111', 'admin', 'Suami'),
  ('caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'c2222222-2222-2222-2222-222222222222', 'member', 'Istri'),
  ('cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'c3333333-3333-3333-3333-333333333333', 'admin', 'Admin B');

-- Seed rows as postgres (auth.uid() is null) to verify nullable audit_log.changed_by.
insert into public.wallets (id, household_id, hlc, name, kind) values
  ('caaa0001-0000-0000-0000-000000000000', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000, '00000000000000000000000000000000'), 'Dompet Awal A', 'cash'),
  ('cbbb0001-0000-0000-0000-000000000000', 'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pg_temp.make_hlc(-120000, '00000000000000000000000000000000'), 'Dompet B', 'bank');

insert into public.categories (id, household_id, hlc, name, kind) values
  ('caaa0002-0000-0000-0000-000000000000', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', pg_temp.make_hlc(-120000, '00000000000000000000000000000000'), 'Kategori Awal A', 'expense');

select ok(
  exists (
    select 1 from public.audit_log
    where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and table_name = 'wallets'
      and row_id = 'caaa0001-0000-0000-0000-000000000000'
      and action = 'insert'
      and changed_by is null
  ),
  'postgres seed insert writes audit_log insert row with nullable changed_by'
);

-- Role, membership, and table validation checks.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select public.apply_changes('wallets', '[]'::jsonb)$$,
  '42501',
  null,
  'anon role cannot execute apply_changes'
);

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', '', true);

select throws_ok(
  $$select public.apply_changes('wallets', '[]'::jsonb)$$,
  'P0001',
  'NOT_MEMBER',
  'authenticated caller without sub claim raises NOT_MEMBER'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c4444444-4444-4444-4444-444444444444","role":"authenticated"}',
  true
);

select throws_ok(
  $$select public.apply_changes('wallets', '[]'::jsonb)$$,
  'P0001',
  'NOT_MEMBER',
  'caller without household membership raises NOT_MEMBER'
);

-- Switch to husband (member of household A).
select set_config(
  'request.jwt.claims',
  '{"sub":"c1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select throws_ok(
  $$select public.apply_changes('household_members', '[]'::jsonb)$$,
  'P0001',
  'UNKNOWN_TABLE',
  'p_table = household_members raises UNKNOWN_TABLE'
);
select throws_ok(
  $$select public.apply_changes('audit_log', '[]'::jsonb)$$,
  'P0001',
  'UNKNOWN_TABLE',
  'p_table = audit_log raises UNKNOWN_TABLE'
);
select throws_ok(
  $$select public.apply_changes(null, '[]'::jsonb)$$,
  'P0001',
  'UNKNOWN_TABLE',
  'p_table = null raises UNKNOWN_TABLE'
);
select throws_ok(
  $$select public.apply_changes('wallets; drop table wallets', '[]'::jsonb)$$,
  'P0001',
  'UNKNOWN_TABLE',
  'injected p_table raises UNKNOWN_TABLE'
);

select is(
  public.apply_changes('wallets', '[]'::jsonb),
  '{"applied": [], "rejected": []}'::jsonb,
  'empty p_rows array returns empty applied and rejected lists'
);

select throws_ok(
  $$select public.apply_changes('wallets', '{}'::jsonb)$$,
  '22023',
  null,
  'non-array p_rows is rejected'
);

-- Happy path: insert wallet, category, and transaction (with string decimal bigints).
select is(
  public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-60000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'name', 'Dompet Tunai',
        'kind', 'cash',
        'opening_balance', '1250000'
      )
    )
  ),
  '{"applied": ["caaa0001-0000-0000-0000-000000000001"], "rejected": []}'::jsonb,
  'apply_changes inserts new wallet with string opening_balance and returns applied id'
);

select ok(
  (
    select opening_balance = 1250000::bigint
      and server_seq > 0
      and updated_by = 'c1111111-1111-1111-1111-111111111111'::uuid
      and created_at is not null
    from public.wallets
    where id = 'caaa0001-0000-0000-0000-000000000001'
  ),
  'inserted wallet populates bigint opening_balance, server_seq, updated_by, and created_at'
);

select ok(
  exists (
    select 1 from public.audit_log
    where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      and table_name = 'wallets'
      and row_id = 'caaa0001-0000-0000-0000-000000000001'
      and action = 'insert'
      and old_data is null
      and new_data->>'name' = 'Dompet Tunai'
      and changed_by = 'c1111111-1111-1111-1111-111111111111'::uuid
  ),
  'wallet insert writes audit_log insert entry with changed_by'
);

select is(
  public.apply_changes(
    'categories',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0002-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-50000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'name', 'Belanja Harian',
        'kind', 'expense',
        'group_kind', 'needs'
      )
    )
  ),
  '{"applied": ["caaa0002-0000-0000-0000-000000000001"], "rejected": []}'::jsonb,
  'apply_changes inserts new category and returns applied id'
);

select is(
  (
    select count(*)::int from public.audit_log
    where table_name = 'categories'
      and row_id = 'caaa0002-0000-0000-0000-000000000001'
      and action = 'insert'
  ),
  1,
  'category insert writes audit_log insert entry'
);

select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-40000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '9007199254740993',
        'category_id', 'caaa0002-0000-0000-0000-000000000001',
        'note', 'Beli awal'
      )
    )
  ),
  '{"applied": ["caaa0003-0000-0000-0000-000000000001"], "rejected": []}'::jsonb,
  'apply_changes inserts transaction with >MAX_SAFE_INTEGER string amount'
);

select ok(
  (
    select t.amount = 9007199254740993::bigint
      and t.server_seq > w.server_seq
      and t.updated_by = 'c1111111-1111-1111-1111-111111111111'::uuid
    from public.transactions t
    join public.wallets w on w.id = 'caaa0001-0000-0000-0000-000000000001'
    where t.id = 'caaa0003-0000-0000-0000-000000000001'
  ),
  'inserted transaction converts decimal string to exact bigint and increments server_seq'
);

select is(
  (
    select new_data->>'amount' from public.audit_log
    where table_name = 'transactions'
      and row_id = 'caaa0003-0000-0000-0000-000000000001'
      and action = 'insert'
  ),
  '9007199254740993',
  'transaction insert audit_log records exact bigint amount'
);

-- Capture tx1 initial server_seq and created_at before update.
select set_config(
  'test.tx1_seq_1',
  (select server_seq::text from public.transactions where id = 'caaa0003-0000-0000-0000-000000000001'),
  true
);
select set_config(
  'test.tx1_created_at',
  (select created_at::text from public.transactions where id = 'caaa0003-0000-0000-0000-000000000001'),
  true
);

-- Wife updates tx1 with newer HLC (-20000 > -40000).
select set_config(
  'request.jwt.claims',
  '{"sub":"c2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);

select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-20000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '350000',
        'category_id', 'caaa0002-0000-0000-0000-000000000001',
        'note', 'Koreksi istri',
        'created_at', '2020-01-01T00:00:00Z'
      )
    )
  ),
  '{"applied": ["caaa0003-0000-0000-0000-000000000001"], "rejected": []}'::jsonb,
  'newer HLC update from household member succeeds'
);

select ok(
  (
    select amount = 350000::bigint
      and note = 'Koreksi istri'
      and updated_by = 'c2222222-2222-2222-2222-222222222222'::uuid
      and server_seq > current_setting('test.tx1_seq_1')::bigint
      and created_at = current_setting('test.tx1_created_at')::timestamptz
    from public.transactions
    where id = 'caaa0003-0000-0000-0000-000000000001'
  ),
  'newer update increments server_seq, updates updated_by, and preserves original created_at'
);

select ok(
  exists (
    select 1 from public.audit_log
    where table_name = 'transactions'
      and row_id = 'caaa0003-0000-0000-0000-000000000001'
      and action = 'update'
      and changed_by = 'c2222222-2222-2222-2222-222222222222'::uuid
      and old_data->>'amount' = '9007199254740993'
      and new_data->>'amount' = '350000'
  ),
  'update writes audit_log update entry with old_data and new_data'
);

-- Capture tx1 server_seq after update.
select set_config(
  'test.tx1_seq_2',
  (select server_seq::text from public.transactions where id = 'caaa0003-0000-0000-0000-000000000001'),
  true
);

-- Husband sends stale HLC (-30000 < -20000) -> rejected, row untouched, audit_log records rejected payload.
select set_config(
  'request.jwt.claims',
  '{"sub":"c1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-30000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '111000',
        'note', 'Kalah LWW'
      )
    )
  ),
  '{"applied": [], "rejected": ["caaa0003-0000-0000-0000-000000000001"]}'::jsonb,
  'stale HLC submission returns id in rejected'
);

select ok(
  (
    select amount = 350000::bigint
      and hlc = pg_temp.make_hlc(-20000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
      and server_seq = current_setting('test.tx1_seq_2')::bigint
    from public.transactions
    where id = 'caaa0003-0000-0000-0000-000000000001'
  ),
  'stale HLC does not alter stored row or server_seq'
);

select ok(
  exists (
    select 1 from public.audit_log
    where table_name = 'transactions'
      and row_id = 'caaa0003-0000-0000-0000-000000000001'
      and action = 'rejected'
      and changed_by = 'c1111111-1111-1111-1111-111111111111'::uuid
      and old_data->>'amount' = '350000'
      and new_data->>'amount' = '111000'
      and new_data->>'note' = 'Kalah LWW'
  ),
  'rejected stale submission writes audit_log rejected entry with rejected payload'
);

-- Focus check 2: exact resend of identical payload (lost response) -> rejected, no duplicates, no seq change.
select set_config(
  'request.jwt.claims',
  '{"sub":"c2222222-2222-2222-2222-222222222222","role":"authenticated"}',
  true
);

select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-20000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '350000',
        'category_id', 'caaa0002-0000-0000-0000-000000000001',
        'note', 'Koreksi istri'
      )
    )
  ),
  '{"applied": [], "rejected": ["caaa0003-0000-0000-0000-000000000001"]}'::jsonb,
  'exact resend with equal HLC returns id in rejected'
);

select ok(
  (select count(*)::int from public.transactions where id = 'caaa0003-0000-0000-0000-000000000001') = 1
  and (select server_seq from public.transactions where id = 'caaa0003-0000-0000-0000-000000000001')
      = current_setting('test.tx1_seq_2')::bigint,
  'exact resend leaves row count at 1 with unchanged server_seq'
);

select ok(
  (select count(*)::int from public.audit_log
   where table_name = 'transactions'
     and row_id = 'caaa0003-0000-0000-0000-000000000001'
     and action = 'rejected') = 2
  and (select count(*)::int from public.audit_log
       where table_name = 'transactions'
         and row_id = 'caaa0003-0000-0000-0000-000000000001'
         and action = 'update') = 1,
  'exact resend writes audit_log rejected without creating duplicate update audit row'
);

-- Soft delete via newer HLC (-10000 > -20000).
select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-10000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'deleted_at', '2026-12-07T12:00:00Z',
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '350000',
        'category_id', 'caaa0002-0000-0000-0000-000000000001',
        'note', 'Koreksi istri'
      )
    )
  ),
  '{"applied": ["caaa0003-0000-0000-0000-000000000001"], "rejected": []}'::jsonb,
  'soft-delete with newer HLC is applied'
);

select ok(
  (
    select deleted_at = '2026-12-07T12:00:00Z'::timestamptz
      and hlc = pg_temp.make_hlc(-10000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    from public.transactions
    where id = 'caaa0003-0000-0000-0000-000000000001'
  ),
  'soft-deleted transaction has deleted_at populated'
);

-- Mixed batches across wallets and categories (inserts + updates + stale rejections in same call).
select is(
  public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000002',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-5000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Bank Mandiri',
        'kind', 'bank',
        'opening_balance', '5000000'
      ),
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-90000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Dompet Tunai Lama',
        'kind', 'cash',
        'opening_balance', '100'
      ),
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000000',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-5000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Dompet Awal Diperbarui',
        'kind', 'cash',
        'opening_balance', '200000'
      )
    )
  ),
  '{"applied": ["caaa0001-0000-0000-0000-000000000002", "caaa0001-0000-0000-0000-000000000000"], "rejected": ["caaa0001-0000-0000-0000-000000000001"]}'::jsonb,
  'mixed wallet batch preserves order and separates applied and rejected ids'
);

select ok(
  exists (
    select 1 from public.audit_log
    where table_name = 'wallets' and row_id = 'caaa0001-0000-0000-0000-000000000002' and action = 'insert'
  )
  and exists (
    select 1 from public.audit_log
    where table_name = 'wallets' and row_id = 'caaa0001-0000-0000-0000-000000000000' and action = 'update'
  )
  and exists (
    select 1 from public.audit_log
    where table_name = 'wallets' and row_id = 'caaa0001-0000-0000-0000-000000000001' and action = 'rejected'
  ),
  'mixed wallet batch records insert, update, and rejected audit_log entries'
);

select is(
  public.apply_changes(
    'categories',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0002-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-4000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Belanja Bulanan',
        'kind', 'expense',
        'group_kind', 'needs'
      ),
      jsonb_build_object(
        'id', 'caaa0002-0000-0000-0000-000000000000',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(-150000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Kategori Kalah',
        'kind', 'expense'
      )
    )
  ),
  '{"applied": ["caaa0002-0000-0000-0000-000000000001"], "rejected": ["caaa0002-0000-0000-0000-000000000000"]}'::jsonb,
  'mixed category batch applies newer update and rejects stale row'
);

-- Focus check 1: CLOCK_AHEAD boundary (+3600000ms ok, +3600001ms raises CLOCK_AHEAD atomically).
select is(
  public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000003',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(3600000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Batas 1 Jam',
        'kind', 'cash'
      )
    )
  ),
  '{"applied": ["caaa0001-0000-0000-0000-000000000003"], "rejected": []}'::jsonb,
  'HLC exactly 1 hour ahead of now() is allowed'
);

select set_config(
  'test.audit_count_before_clock_ahead',
  (select count(*)::text from public.audit_log),
  true
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000004',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(0, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Baris Valid Di Batch',
        'kind', 'cash'
      ),
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000005',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(3600001, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Jam Masa Depan',
        'kind', 'cash'
      )
    )
  )$$,
  'P0001',
  'CLOCK_AHEAD',
  'batch containing HLC > 1 hour ahead of now() raises CLOCK_AHEAD'
);

select is(
  (
    select count(*)::int from public.wallets
    where id in ('caaa0001-0000-0000-0000-000000000004', 'caaa0001-0000-0000-0000-000000000005')
  ),
  0,
  'failed CLOCK_AHEAD batch writes 0 rows including valid sibling rows'
);

select is(
  (select count(*)::int from public.audit_log),
  current_setting('test.audit_count_before_clock_ahead')::int,
  'failed CLOCK_AHEAD batch writes 0 audit_log rows'
);

select throws_ok(
  $$select public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000009',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(7200000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '1000'
      )
    )
  )$$,
  'P0001',
  'CLOCK_AHEAD',
  'transaction with HLC 2 hours ahead raises CLOCK_AHEAD'
);

-- Malformed HLC rejections (22023 / INVALID_HLC) leave tables and audit_log untouched.
select set_config(
  'test.audit_count_before_invalid_hlc',
  (select count(*)::text from public.audit_log),
  true
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000001',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', '99999',
        'name', 'Timpa Malformed',
        'kind', 'cash'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'malformed numeric HLC 99999 raises INVALID_HLC'
);

select ok(
  (
    select name = 'Dompet Tunai'
      and hlc = pg_temp.make_hlc(-60000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    from public.wallets
    where id = 'caaa0001-0000-0000-0000-000000000001'
  ),
  'rejected malformed HLC leaves existing wallet untouched'
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000090',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'name', 'Tanpa HLC',
        'kind', 'cash'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'missing hlc raises INVALID_HLC'
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000091',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', null,
        'name', 'Null HLC',
        'kind', 'cash'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'null hlc raises INVALID_HLC'
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000092',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(0, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'),
        'name', 'Huruf Besar HLC',
        'kind', 'cash'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'uppercase hex nodeId in hlc raises INVALID_HLC'
);

select throws_ok(
  $$select public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000093',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(0, 'dev1'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000001',
        'amount', '1000'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'short nodeId in hlc raises INVALID_HLC'
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000094',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(0, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'Valid Dalam Batch',
        'kind', 'cash'
      ),
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000095',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', '99999',
        'name', 'Invalid Dalam Batch',
        'kind', 'cash'
      )
    )
  )$$,
  '22023',
  'INVALID_HLC',
  'mixed batch containing malformed HLC raises INVALID_HLC'
);

select is(
  (
    select count(*)::int from public.wallets
    where id in (
      'caaa0001-0000-0000-0000-000000000090',
      'caaa0001-0000-0000-0000-000000000091',
      'caaa0001-0000-0000-0000-000000000092',
      'caaa0001-0000-0000-0000-000000000094',
      'caaa0001-0000-0000-0000-000000000095'
    )
  ),
  0,
  'failed INVALID_HLC calls write 0 wallet rows including valid sibling rows'
);

select is(
  (
    select count(*)::int from public.transactions
    where id = 'caaa0003-0000-0000-0000-000000000093'
  ),
  0,
  'failed INVALID_HLC transaction call writes 0 transaction rows'
);

select is(
  (select count(*)::int from public.audit_log),
  current_setting('test.audit_count_before_invalid_hlc')::int,
  'failed INVALID_HLC calls write 0 audit_log rows'
);

-- Deferred FK: transaction pushed before its newly created wallet in one SQL transaction.
select is(
  public.apply_changes(
    'transactions',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0003-0000-0000-0000-000000000020',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(1000, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'kind', 'expense',
        'occurred_on', '2026-12-07',
        'wallet_id', 'caaa0001-0000-0000-0000-000000000020',
        'amount', '45000'
      )
    )
  ),
  '{"applied": ["caaa0003-0000-0000-0000-000000000020"], "rejected": []}'::jsonb,
  'transaction referencing future wallet succeeds via deferred FK in apply_changes'
);

select is(
  public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'caaa0001-0000-0000-0000-000000000020',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(1001, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
        'name', 'OVO',
        'kind', 'ewallet',
        'opening_balance', '0'
      )
    )
  ),
  '{"applied": ["caaa0001-0000-0000-0000-000000000020"], "rejected": []}'::jsonb,
  'subsequent wallet insert satisfies deferred FK in same transaction'
);

select lives_ok(
  $$set constraints all immediate$$,
  'deferred constraints pass immediately once wallet is created'
);
set constraints all deferred;

select ok(
  exists (select 1 from public.transactions where id = 'caaa0003-0000-0000-0000-000000000020')
  and exists (select 1 from public.wallets where id = 'caaa0001-0000-0000-0000-000000000020'),
  'both deferred transaction and wallet exist'
);

-- audit_log RLS isolation, insert validation, and immutability.
select ok(
  (select count(*)::int from public.audit_log where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') > 0
  and (select count(*)::int from public.audit_log where household_id = 'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb') = 0,
  'member A sees household A audit_log and 0 rows of household B'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}',
  true
);
select is(
  (select count(*)::int from public.audit_log where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0,
  'member B sees 0 rows of household A audit_log'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c4444444-4444-4444-4444-444444444444","role":"authenticated"}',
  true
);
select is(
  (select count(*)::int from public.audit_log),
  0,
  'outsider sees 0 audit_log rows'
);

-- Switch back to husband (member of household A).
select set_config(
  'request.jwt.claims',
  '{"sub":"c1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select throws_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      'wallets',
      'cbbb0001-0000-0000-0000-000000000000',
      'rejected',
      '{}'::jsonb,
      'c1111111-1111-1111-1111-111111111111'
    )$$,
  '42501',
  null,
  'member A cannot insert audit_log row for household B'
);

select throws_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'caaa0001-0000-0000-0000-000000000001',
      'rejected',
      '{}'::jsonb,
      'c2222222-2222-2222-2222-222222222222'
    )$$,
  '42501',
  null,
  'member A cannot insert audit_log row impersonating another changed_by'
);

select throws_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'caaa0001-0000-0000-0000-000000000001',
      'rejected',
      '{}'::jsonb,
      null
    )$$,
  '42501',
  null,
  'member A cannot insert audit_log row with null changed_by'
);

select lives_ok(
  $$insert into public.audit_log (household_id, table_name, row_id, action, new_data, changed_by)
    values (
      'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'wallets',
      'caaa0001-0000-0000-0000-000000000001',
      'rejected',
      '{"note":"manual"}'::jsonb,
      'c1111111-1111-1111-1111-111111111111'
    )$$,
  'member A can insert own audit_log row when changed_by = auth.uid()'
);

select is(
  pg_temp.exec_row_count($$update public.audit_log set action = 'insert' where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$),
  0,
  'member A updates 0 audit_log rows (no UPDATE policy)'
);

select is(
  pg_temp.exec_row_count($$delete from public.audit_log where household_id = 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$),
  0,
  'member A deletes 0 audit_log rows (no DELETE policy)'
);

-- Cross-household apply_changes rejections via RLS.
select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'cbbb0001-0000-0000-0000-000000000099',
        'household_id', 'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        'hlc', pg_temp.make_hlc(1000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'name', 'Serobot B',
        'kind', 'cash'
      )
    )
  )$$,
  '42501',
  null,
  'apply_changes rejects inserting into another household'
);

select throws_ok(
  $$select public.apply_changes(
    'wallets',
    jsonb_build_array(
      jsonb_build_object(
        'id', 'cbbb0001-0000-0000-0000-000000000000',
        'household_id', 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'hlc', pg_temp.make_hlc(100000, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
        'name', 'Timpa B',
        'kind', 'cash'
      )
    )
  )$$,
  '42501',
  null,
  'apply_changes rejects overwriting existing row belonging to another household'
);

reset role;
select set_config('request.jwt.claims', '', true);
select is(
  (select name from public.wallets where id = 'cbbb0001-0000-0000-0000-000000000000'),
  'Dompet B',
  'household B wallet remains intact'
);

select * from finish();
rollback;
