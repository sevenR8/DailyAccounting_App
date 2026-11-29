import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareCashExchange, getEsunSpotSellRate, getPreferredTravelRate, getTravelReferenceRate,
  parseTravelAmountExpression, travelSummary, validateTravelPlan,
} from './travel-mode.js';

test('相同台幣按玉山即期賣出可換日幣，與實際換匯分開比較', () => {
  assert.deepEqual(compareCashExchange(16215, 78755, 0.2087, 'JPY'), {
    bankAmount: 77695, difference: 1060,
  });
  assert.equal(compareCashExchange(16215, 78755, 0, 'JPY'), null);
});

test('玉山報價讀取失敗時不會冒充其他來源的參考匯率', async () => {
  const quote = await getEsunSpotSellRate('JPY', {
    fetchImpl: async (url) => {
      assert.equal(url, '/api/esun-rate?currency=JPY');
      return { ok: true, json: async () => ({
        currency: 'JPY', rate: 0.2087, kind: 'spot_sell',
        quotedAt: '2026-11-30T02:35:20+08:00',
      }) };
    },
  });
  assert.equal(quote.rate, 0.2087);
  assert.equal(await getEsunSpotSellRate('JPY', {
    fetchImpl: async () => { throw new Error('offline'); },
  }), null);
});

test('旅程背景匯率優先沿用玉山牌告，無法取得時才退回一般參考匯率', async () => {
  const options = {
    bankRate: async () => ({ rate: 0.2087, quotedAt: '2026-11-30T02:35:20+08:00' }),
    referenceRate: async () => { throw new Error('玉山可用時不需讀一般參考匯率'); },
  };
  assert.deepEqual(await getPreferredTravelRate('JPY', options), {
    rate: 0.2087, updatedAt: '2026-11-30T02:35:20+08:00', stale: false,
  });
  assert.equal((await getPreferredTravelRate('JPY', {
    bankRate: async () => null,
    referenceRate: async () => ({ rate: 0.2069, updatedAt: '2026-11-29' }),
  })).rate, 0.2069);
});

test('旅遊快速記帳可加總日幣整數與其他幣別小數', () => {
  assert.equal(parseTravelAmountExpression('350+50', 'JPY'), 400);
  assert.equal(parseTravelAmountExpression('3.5＋1.2', 'USD'), 4.7);
  assert.equal(parseTravelAmountExpression('0.1+0.2', 'USD'), 0.3);
  assert.equal(parseTravelAmountExpression('3.5', 'JPY'), null);
  assert.equal(parseTravelAmountExpression('3.123', 'USD'), null);
});

test('現金與信用卡一起扣旅遊扣打，但台幣按實際換匯及參考匯率分別換算', () => {
  const trip = {
    starts_on: '2026-11-09', ends_on: '2026-11-13', currency_code: 'JPY',
    budget_amount: 50000, exchanged_cash_amount: 20000, cash_cost_twd: 4000,
    reference_rate_twd: 0.22,
  };
  const summary = travelSummary(trip, [
    { amount: 10000, payment_method: 'cash' },
    { amount: 5000, payment_method: 'credit_card' },
  ], '2026-11-10T12:00:00+08:00');
  assert.equal(summary.spent, 15000);
  assert.equal(summary.remaining, 35000);
  assert.equal(summary.remainingDays, 4);
  assert.equal(summary.dailyAvailable, 8750);
  assert.equal(summary.budgetTwd, 10600);
  assert.equal(summary.spentTwd, 3100);
  assert.equal(summary.remainingTwd, 7500);
  assert.equal(summary.dailyAvailableTwd, 1875);
});

test('結束後的旅程仍可回看，沒有每日可花', () => {
  const summary = travelSummary({
    starts_on: '2026-01-01', ends_on: '2026-01-05', budget_amount: 10000,
    exchanged_cash_amount: 0, cash_cost_twd: 0, reference_rate_twd: 0.2,
  }, [{ amount: 3000, payment_method: 'cash' }], '2026-11-30T12:00:00+08:00');
  assert.equal(summary.spent, 3000);
  assert.equal(summary.remainingDays, 0);
  assert.equal(summary.dailyAvailable, null);
  assert.equal(summary.dailyAvailableTwd, null);
});

test('旅遊收回款保留原付款方式並把金額加回同一趟旅程扣打', () => {
  const summary = travelSummary({
    starts_on: '2026-11-29', ends_on: '2026-12-03', currency_code: 'JPY',
    budget_amount: 50000, exchanged_cash_amount: 20000, cash_cost_twd: 4000,
    reference_rate_twd: 0.22,
  }, [
    { amount: 2000, payment_method: 'cash', is_reimbursement: false },
    { amount: 350, payment_method: 'cash', is_reimbursement: true },
    { amount: 1000, payment_method: 'credit_card', is_reimbursement: false },
  ], '2026-11-30T12:00:00+08:00');
  assert.equal(summary.cash, 1650);
  assert.equal(summary.creditCard, 1000);
  assert.equal(summary.spent, 2650);
  assert.equal(summary.remaining, 47350);
  assert.equal(summary.spentTwd, 550);
});

test('旅程日期、扣打和實際換匯成本需有效', () => {
  const valid = { name: '東京', startsOn: '2026-12-01', endsOn: '2026-12-05', currencyCode: 'JPY', budgetAmount: 50000, exchangedCashAmount: 20000, cashCostTwd: 4000 };
  assert.equal(validateTravelPlan(valid), null);
  assert.match(validateTravelPlan({ ...valid, endsOn: '2026-11-30' }), /日期/);
  assert.match(validateTravelPlan({ ...valid, endsOn: '2026-02-30' }), /日期/);
  assert.equal(validateTravelPlan({ ...valid, exchangedCashAmount: 60000 }), null);
  assert.match(validateTravelPlan({ ...valid, exchangedCashAmount: -1 }), /已換現金/);
  assert.match(validateTravelPlan({ ...valid, cashCostTwd: 0 }), /台幣/);
  assert.equal(validateTravelPlan({ ...valid, currencyCode: 'USD', budgetAmount: 0.29, exchangedCashAmount: 0, cashCostTwd: 0 }), null);
});

test('公開參考匯率會快取至下次更新，離線時沿用並標明舊資料', async () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  let fetchCount = 0;
  const fetchImpl = async () => {
    fetchCount += 1;
    return { ok: true, json: async () => ({
      result: 'success', base_code: 'JPY', rates: { TWD: 0.206852 },
      time_last_update_unix: 1000, time_next_update_unix: 100000,
    }) };
  };
  const initial = await getTravelReferenceRate('JPY', { fetchImpl, storage, now: 2000 });
  const cached = await getTravelReferenceRate('JPY', { fetchImpl, storage, now: 3000 });
  const offline = await getTravelReferenceRate('JPY', {
    fetchImpl: async () => { throw new Error('offline'); }, storage, now: 100000001,
  });
  assert.equal(initial.rate, 0.206852);
  assert.equal(cached.rate, 0.206852);
  assert.equal(fetchCount, 1);
  assert.equal(offline.stale, true);
});
