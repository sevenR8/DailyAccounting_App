-- 旅遊收回款與日常收回款使用相同語義，但保存在獨立旅遊開銷表。
alter table public.travel_expense_entries
  add column if not exists is_reimbursement boolean not null default false;

comment on column public.travel_expense_entries.is_reimbursement is
  'true 表示旅途中收到的收回款；金額維持正數，旅遊扣打計算時扣回同付款方式的淨開銷。';
