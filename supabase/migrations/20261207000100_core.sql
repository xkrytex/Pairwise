-- Global monotonic sequence for incremental pull cursors across synced tables.
create sequence public.sync_seq;
grant usage, select on sequence public.sync_seq to authenticated, service_role;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  payday smallint not null default 25 check (payday between 1 and 31),
  timezone text not null default 'Asia/Jakarta',
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'member')),
  display_name text not null default '',
  created_at timestamptz not null default now(),
  primary key (household_id, user_id),
  unique (user_id)
);

-- Security definer avoids recursive RLS evaluation when policies query household_members.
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
  );
$$;

revoke all on function public.is_member(uuid) from public;
grant execute on function public.is_member(uuid) to anon, authenticated, service_role;

revoke all on function public.is_admin(uuid) from public;
grant execute on function public.is_admin(uuid) to anon, authenticated, service_role;

create table public.wallets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null,
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 60),
  kind text not null check (kind in (
    'cash', 'bank', 'ewallet', 'credit_card', 'paylater',
    'investment', 'gold', 'receivable', 'debt', 'arisan'
  )),
  owner_user_id uuid,
  currency char(3) not null default 'IDR',
  opening_balance bigint not null default 0,
  reconciled_on date,
  sort_order int not null default 0,
  -- Enables household-scoped composite FKs so RLS cannot be bypassed via cross-tenant references.
  unique (household_id, id)
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null,
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 60),
  kind text not null check (kind in ('income', 'expense')),
  parent_id uuid,
  icon text,
  group_kind text check (group_kind in ('needs', 'wants', 'savings')),
  sort_order int not null default 0,
  unique (household_id, id),
  foreign key (household_id, parent_id)
    references public.categories(household_id, id) deferrable initially deferred
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  hlc text not null,
  updated_by uuid,
  deleted_at timestamptz,
  server_seq bigint not null,
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('income', 'expense', 'transfer', 'adjustment')),
  occurred_on date not null,
  wallet_id uuid not null,
  to_wallet_id uuid,
  amount bigint not null,
  category_id uuid,
  paid_by uuid,
  note text check (char_length(note) <= 500),
  tags text[] not null default '{}'::text[],
  parent_id uuid,
  unique (household_id, id),
  foreign key (household_id, wallet_id)
    references public.wallets(household_id, id) deferrable initially deferred,
  foreign key (household_id, to_wallet_id)
    references public.wallets(household_id, id) deferrable initially deferred,
  foreign key (household_id, category_id)
    references public.categories(household_id, id) deferrable initially deferred,
  foreign key (household_id, parent_id)
    references public.transactions(household_id, id) deferrable initially deferred,
  check (
    (kind = 'transfer' and to_wallet_id is not null and to_wallet_id <> wallet_id)
    or (kind <> 'transfer' and to_wallet_id is null)
  ),
  check (
    (kind = 'adjustment' and amount <> 0)
    or (kind <> 'adjustment' and amount > 0)
  )
);

create index wallets_household_server_seq_idx on public.wallets (household_id, server_seq);
create index categories_household_server_seq_idx on public.categories (household_id, server_seq);
create index transactions_household_server_seq_idx on public.transactions (household_id, server_seq);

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
    end if;
  end if;

  return new;
end;
$$;

create trigger wallets_sync_before_write
  before insert or update on public.wallets
  for each row execute function public.sync_before_write();

create trigger categories_sync_before_write
  before insert or update on public.categories
  for each row execute function public.sync_before_write();

create trigger transactions_sync_before_write
  before insert or update on public.transactions
  for each row execute function public.sync_before_write();

-- Row Level Security across all tables. Synced tables disallow DELETE (soft-delete via deleted_at).
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.wallets enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;

create policy households_select_member
  on public.households for select to authenticated
  using (public.is_member(id));

create policy households_update_admin
  on public.households for update to authenticated
  using (public.is_admin(id))
  with check (public.is_admin(id));

create policy household_members_select_member
  on public.household_members for select to authenticated
  using (public.is_member(household_id));

create policy wallets_select_member
  on public.wallets for select to authenticated
  using (public.is_member(household_id));

create policy wallets_insert_member
  on public.wallets for insert to authenticated
  with check (public.is_member(household_id));

create policy wallets_update_member
  on public.wallets for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

create policy categories_select_member
  on public.categories for select to authenticated
  using (public.is_member(household_id));

create policy categories_insert_member
  on public.categories for insert to authenticated
  with check (public.is_member(household_id));

create policy categories_update_member
  on public.categories for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

create policy transactions_select_member
  on public.transactions for select to authenticated
  using (public.is_member(household_id));

create policy transactions_insert_member
  on public.transactions for insert to authenticated
  with check (public.is_member(household_id));

create policy transactions_update_member
  on public.transactions for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));
