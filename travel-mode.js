export const TRAVEL_CURRENCIES = [
  ['JPY', '日幣 JPY'],
  ['USD', '美元 USD'],
  ['EUR', '歐元 EUR'],
  ['KRW', '韓元 KRW'],
  ['GBP', '英鎊 GBP'],
  ['HKD', '港幣 HKD'],
  ['SGD', '新加坡幣 SGD'],
  ['TWD', '新台幣 TWD'],
];

const currencies = new Set(TRAVEL_CURRENCIES.map(([code]) => code));
const wholeUnitCurrencies = new Set(['JPY', 'KRW', 'TWD']);
const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const isValidDay = (iso) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso ?? '')) return false;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso;
};
const hasValidPrecision = (amount, digits) => {
  const scaled = amount * 10 ** digits;
  return Math.abs(scaled - Math.round(scaled)) < 1e-7;
};

export function localDay(date = new Date()) {
  const value = new Date(date);
  const pad = (part) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function currencyDigits(code) {
  return wholeUnitCurrencies.has(code) ? 0 : 2;
}

export function compareCashExchange(cashCostTwd, exchangedCashAmount, spotSellRate, currencyCode) {
  const cost = Number(cashCostTwd);
  const exchanged = Number(exchangedCashAmount);
  const rate = Number(spotSellRate);
  if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(exchanged)
    || exchanged <= 0 || !Number.isFinite(rate) || rate <= 0) return null;
  const bankAmount = Math.round(cost / rate * 10 ** currencyDigits(currencyCode))
    / 10 ** currencyDigits(currencyCode);
  if (!Number.isFinite(bankAmount)) return null;
  return { bankAmount, difference: Math.round((exchanged - bankAmount)
    * 10 ** currencyDigits(currencyCode)) / 10 ** currencyDigits(currencyCode) };
}

export async function getEsunSpotSellRate(currencyCode, { fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl('/api/esun-rate?currency=' + encodeURIComponent(currencyCode), {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const quote = await response.json();
    return quote.currency === currencyCode && quote.kind === 'spot_sell'
      && Number.isFinite(Number(quote.rate)) && Number(quote.rate) > 0
      ? { rate: Number(quote.rate), quotedAt: quote.quotedAt } : null;
  } catch (_error) {
    return null;
  }
}

export async function getPreferredTravelRate(currencyCode, {
  bankRate = getEsunSpotSellRate,
  referenceRate = getTravelReferenceRate,
} = {}) {
  const bank = await bankRate(currencyCode);
  return bank
    ? { rate: bank.rate, updatedAt: bank.quotedAt, stale: false }
    : referenceRate(currencyCode);
}

export function parseTravelAmountExpression(value, code) {
  const expression = String(value ?? '').replaceAll('＋', '+').replace(/\s+/g, '');
  const digits = currencyDigits(code);
  const valid = digits === 0
    ? /^\d+(?:\+\d+)*$/.test(expression)
    : /^\d+(?:\.\d{1,2})?(?:\+\d+(?:\.\d{1,2})?)*$/.test(expression);
  if (!valid) return null;
  const scale = 10 ** digits;
  const minorUnits = expression.split('+')
    .reduce((total, part) => total + Math.round(Number(part) * scale), 0);
  return Number.isSafeInteger(minorUnits) && minorUnits > 0
    ? minorUnits / scale : null;
}

export function validateTravelPlan({
  name, startsOn, endsOn, currencyCode, budgetAmount, exchangedCashAmount = 0, cashCostTwd = 0,
}) {
  const title = String(name ?? '').trim();
  const budget = Number(budgetAmount);
  const cash = Number(exchangedCashAmount || 0);
  const cost = Number(cashCostTwd || 0);
  const digits = currencyDigits(currencyCode);
  if (!title || title.length > 80) return '請輸入 1–80 字的旅程名稱。';
  if (!isValidDay(startsOn)
    || !isValidDay(endsOn)
    || endsOn < startsOn) return '請設定有效的出國起迄日期。';
  if (!currencies.has(currencyCode)) return '請選擇旅遊幣別。';
  if (!Number.isFinite(budget) || budget <= 0
    || !hasValidPrecision(budget, digits)) {
    return '請輸入有效的旅遊總開銷扣打。';
  }
  if (!Number.isFinite(cash) || cash < 0
    || !hasValidPrecision(cash, digits)) {
    return '請輸入有效的已換現金金額。';
  }
  if (!Number.isFinite(cost) || cost < 0 || (cash > 0) !== (cost > 0)) {
    return '填寫已換現金時，也請填實際花費的台幣。';
  }
  return null;
}

export function travelSummary(trip, entries = [], now = new Date()) {
  const totalFor = (method) => entries
    .filter((entry) => entry.payment_method === method)
    .reduce((total, entry) => total
      + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0);
  const cash = totalFor('cash');
  const creditCard = totalFor('credit_card');
  const spent = cash + creditCard;
  const budget = Number(trip.budget_amount || 0);
  const rate = Number(trip.reference_rate_twd || (trip.currency_code === 'TWD' ? 1 : 0));
  const exchangedCash = Number(trip.exchanged_cash_amount || 0);
  const cashCost = Number(trip.cash_cost_twd || 0);
  const cashRate = exchangedCash > 0 ? cashCost / exchangedCash : 0;
  const today = localDay(now);
  const remainingDays = today > trip.ends_on
    ? 0
    : dayNumber(trip.ends_on) - dayNumber(today < trip.starts_on ? trip.starts_on : today) + 1;
  const converted = (amount, cashPortion) => {
    const actualPortion = Math.min(Math.max(0, amount), Math.max(0, cashPortion));
    const referencePortion = amount - actualPortion;
    if (referencePortion !== 0 && rate <= 0) return null;
    return Math.round(actualPortion * cashRate + referencePortion * rate);
  };
  const remaining = budget - spent;
  const budgetTwd = converted(budget, exchangedCash);
  const spentTwd = converted(spent, Math.min(Math.max(0, cash), exchangedCash));
  const remainingTwd = budgetTwd === null || spentTwd === null ? null : budgetTwd - spentTwd;
  return {
    cash, creditCard, spent, budget, remaining, remainingDays,
    dailyAvailable: remainingDays > 0 ? Math.floor(remaining / remainingDays) : null,
    dailyAvailableTwd: remainingDays > 0 && remainingTwd !== null
      ? Math.floor(remainingTwd / remainingDays) : null,
    budgetTwd,
    spentTwd,
    remainingTwd,
    cashRate,
    referenceRate: rate || null,
    isCurrent: today >= trip.starts_on && today <= trip.ends_on,
  };
}

export async function getTravelReferenceRate(currencyCode, {
  fetchImpl = fetch,
  storage = globalThis.localStorage,
  now = Date.now(),
} = {}) {
  if (currencyCode === 'TWD') {
    return { rate: 1, updatedAt: new Date(now).toISOString(), stale: false };
  }
  if (!currencies.has(currencyCode)) return null;
  const key = `daily-ledger-travel-rate-${currencyCode}`;
  let cached = null;
  try {
    cached = JSON.parse(storage?.getItem(key) || 'null');
  } catch (_error) {
    cached = null;
  }
  if (cached?.rate > 0 && cached.nextUpdateAt > now) {
    return { rate: cached.rate, updatedAt: cached.updatedAt, stale: false };
  }
  try {
    const response = await fetchImpl(`https://open.er-api.com/v6/latest/${currencyCode}`);
    if (!response.ok) throw new Error('rate_unavailable');
    const data = await response.json();
    const rate = Number(data.rates?.TWD);
    if (data.result !== 'success' || data.base_code !== currencyCode
      || !Number.isFinite(rate) || rate <= 0) throw new Error('invalid_rate');
    const updatedAt = new Date(Number(data.time_last_update_unix) * 1000).toISOString();
    const nextUpdateAt = Math.max(now + 3_600_000, Number(data.time_next_update_unix) * 1000 || 0);
    try {
      storage?.setItem(key, JSON.stringify({ rate, updatedAt, nextUpdateAt }));
    } catch (_error) {
      // Offline storage is optional; the fetched rate can still be used.
    }
    return { rate, updatedAt, stale: false };
  } catch (_error) {
    return cached?.rate > 0
      ? { rate: cached.rate, updatedAt: cached.updatedAt, stale: true }
      : null;
  }
}
