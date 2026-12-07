create table public.audit_log (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  table_name text not null,
  row_id uuid not null,
  action text not null check (action in ('insert', 'update', 'rejected')),
  old_data jsonb,
  new_data jsonb,
  changed_by uuid,
  changed_at timestamptz not null default now()
);

create index audit_log_household_id_idx on public.audit_log (household_id, id);

alter table public.audit_log enable row level security;

create policy audit_log_select_member
  on public.audit_log for select to authenticated
  using (public.is_member(household_id));

create policy audit_log_insert_member
  on public.audit_log for insert to authenticated
  with check (public.is_member(household_id) and changed_by = auth.uid());

-- Security definer allows audit recording during privileged seed/admin writes; changed_by stays nullable when auth.uid() is null.
create or replace function public.audit_after_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log (
      household_id,
      table_name,
      row_id,
      action,
      old_data,
      new_data,
      changed_by
    ) values (
      new.household_id,
      tg_table_name,
      new.id,
      'insert',
      null,
      to_jsonb(new),
      coalesce(new.updated_by, auth.uid())
    );
  elsif tg_op = 'UPDATE' then
    insert into public.audit_log (
      household_id,
      table_name,
      row_id,
      action,
      old_data,
      new_data,
      changed_by
    ) values (
      new.household_id,
      tg_table_name,
      new.id,
      'update',
      to_jsonb(old),
      to_jsonb(new),
      coalesce(new.updated_by, auth.uid())
    );
  end if;

  return null;
end;
$$;

create trigger wallets_audit_after_write
  after insert or update on public.wallets
  for each row execute function public.audit_after_write();

create trigger categories_audit_after_write
  after insert or update on public.categories
  for each row execute function public.audit_after_write();

create trigger transactions_audit_after_write
  after insert or update on public.transactions
  for each row execute function public.audit_after_write();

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
  if p_table is null or p_table not in ('wallets', 'categories', 'transactions') then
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

alter publication supabase_realtime add table public.wallets, public.categories, public.transactions;
