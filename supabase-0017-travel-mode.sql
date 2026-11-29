-- 旅遊記帳使用獨立資料表，不會修改日常 expense_entries 或 accounting_periods。
create table if not exists public.travel_trips (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.ledgers(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  starts_on date not null,
  ends_on date not null,
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  budget_amount numeric(14,2) not null check (budget_amount > 0),
  exchanged_cash_amount numeric(14,2) not null default 0 check (exchanged_cash_amount >= 0),
  cash_cost_twd numeric(14,2) not null default 0 check (cash_cost_twd >= 0),
  reference_rate_twd numeric(14,8) check (reference_rate_twd > 0),
  reference_rate_updated_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (ledger_id, id),
  check (ends_on >= starts_on),
  check ((exchanged_cash_amount = 0 and cash_cost_twd = 0)
    or (exchanged_cash_amount > 0 and cash_cost_twd > 0))
);

create table if not exists public.travel_expense_entries (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.ledgers(id) on delete cascade,
  trip_id uuid not null,
  item_name text not null check (char_length(trim(item_name)) between 1 and 100),
  item_detail text,
  category_name text not null check (char_length(trim(category_name)) between 1 and 50),
  amount numeric(14,2) not null check (amount > 0),
  payment_method public.payment_method not null,
  occurred_at_local timestamp without time zone not null,
  recorder_member_id uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (ledger_id, trip_id) references public.travel_trips(ledger_id, id) on delete cascade,
  foreign key (ledger_id, recorder_member_id)
    references public.ledger_members(ledger_id, user_id)
);

create index if not exists travel_trips_ledger_dates
  on public.travel_trips (ledger_id, starts_on desc);
create index if not exists travel_expenses_trip_dates
  on public.travel_expense_entries (trip_id, occurred_at_local desc);

create or replace function public.validate_travel_expense_date()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  trip_start date;
  trip_end date;
begin
  select starts_on, ends_on into trip_start, trip_end
  from public.travel_trips
  where ledger_id = new.ledger_id and id = new.trip_id;
  if trip_start is null or new.occurred_at_local::date
    not between trip_start and trip_end then
    raise exception 'travel_expense_outside_trip';
  end if;
  return new;
end;
$$;

drop trigger if exists travel_expense_date_check on public.travel_expense_entries;
create trigger travel_expense_date_check
  before insert or update on public.travel_expense_entries
  for each row execute function public.validate_travel_expense_date();

create or replace function public.validate_travel_trip_dates()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.starts_on <> old.starts_on or new.ends_on <> old.ends_on)
    and exists (
      select 1 from public.travel_expense_entries
      where trip_id = new.id and ledger_id = new.ledger_id
        and occurred_at_local::date not between new.starts_on and new.ends_on
    ) then
    raise exception 'travel_trip_dates_exclude_expenses';
  end if;
  return new;
end;
$$;

drop trigger if exists travel_trip_dates_check on public.travel_trips;
create trigger travel_trip_dates_check
  before update on public.travel_trips
  for each row execute function public.validate_travel_trip_dates();

drop trigger if exists travel_trips_set_updated_at on public.travel_trips;
create trigger travel_trips_set_updated_at
  before update on public.travel_trips
  for each row execute function public.set_financial_record_updated_at();
drop trigger if exists travel_expenses_set_updated_at on public.travel_expense_entries;
create trigger travel_expenses_set_updated_at
  before update on public.travel_expense_entries
  for each row execute function public.set_financial_record_updated_at();

alter table public.travel_trips enable row level security;
alter table public.travel_expense_entries enable row level security;

drop policy if exists "帳本成員可讀取旅程" on public.travel_trips;
create policy "帳本成員可讀取旅程"
  on public.travel_trips for select
  using (public.is_ledger_member(ledger_id));
drop policy if exists "帳本成員可建立旅程" on public.travel_trips;
create policy "帳本成員可建立旅程"
  on public.travel_trips for insert
  with check (public.is_ledger_member(ledger_id) and created_by = auth.uid());
drop policy if exists "建立者可修改旅程" on public.travel_trips;
create policy "建立者可修改旅程"
  on public.travel_trips for update
  using (created_by = auth.uid() or public.is_ledger_owner(ledger_id))
  with check (public.is_ledger_member(ledger_id)
    and (created_by = auth.uid() or public.is_ledger_owner(ledger_id)));
drop policy if exists "建立者可刪除旅程" on public.travel_trips;
create policy "建立者可刪除旅程"
  on public.travel_trips for delete
  using (created_by = auth.uid() or public.is_ledger_owner(ledger_id));

drop policy if exists "帳本成員可讀取旅遊開銷" on public.travel_expense_entries;
create policy "帳本成員可讀取旅遊開銷"
  on public.travel_expense_entries for select
  using (public.is_ledger_member(ledger_id));
drop policy if exists "帳本成員可新增自己記錄的旅遊開銷" on public.travel_expense_entries;
create policy "帳本成員可新增自己記錄的旅遊開銷"
  on public.travel_expense_entries for insert
  with check (public.is_ledger_member(ledger_id) and recorder_member_id = auth.uid());
drop policy if exists "記錄者可修改旅遊開銷" on public.travel_expense_entries;
create policy "記錄者可修改旅遊開銷"
  on public.travel_expense_entries for update
  using (recorder_member_id = auth.uid() or public.is_ledger_owner(ledger_id))
  with check (public.is_ledger_member(ledger_id)
    and (recorder_member_id = auth.uid() or public.is_ledger_owner(ledger_id)));
drop policy if exists "記錄者可刪除旅遊開銷" on public.travel_expense_entries;
create policy "記錄者可刪除旅遊開銷"
  on public.travel_expense_entries for delete
  using (recorder_member_id = auth.uid() or public.is_ledger_owner(ledger_id));

grant select, insert, update, delete on public.travel_trips to authenticated;
grant select, insert, update, delete on public.travel_expense_entries to authenticated;
