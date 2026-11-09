-- 每期手動記錄「上期信用卡帳單」中實際屬於投資的部分。
-- 既有週期預設為 0，不會改動帳單總額或歷史記帳。
alter table public.accounting_periods
  add column if not exists previous_card_investment_amount integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'accounting_periods_card_investment_check'
       and conrelid = 'public.accounting_periods'::regclass
  ) then
    alter table public.accounting_periods
      add constraint accounting_periods_card_investment_check
      check (
        previous_card_investment_amount >= 0
        and previous_card_investment_amount <= coalesce(previous_card_bill_amount, 0)
      );
  end if;
end;
$$;
