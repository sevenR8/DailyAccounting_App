import {
  TRAVEL_CURRENCIES, compareCashExchange, currencyDigits, getEsunSpotSellRate,
  getPreferredTravelRate, getTravelReferenceRate,
  localDay, parseTravelAmountExpression, travelSummary, validateTravelPlan,
} from './travel-mode.js?v=5';
import { buildExpenseTemplates, findExpenseTemplates } from './daily-history.js?v=46';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const money = (amount, code) => new Intl.NumberFormat('zh-TW', {
  maximumFractionDigits: currencyDigits(code),
  minimumFractionDigits: currencyDigits(code),
}).format(Number(amount || 0));
const twd = (amount) => amount == null ? '換算中' : `約 NT$ ${money(amount, 'TWD')}`;
const currencyOptions = (selected = 'JPY') => TRAVEL_CURRENCIES.map(([code, label]) =>
  `<option value="${code}" ${code === selected ? 'selected' : ''}>${label}</option>`).join('');
const dateAfter = (iso, days) => {
  const value = new Date(`${iso}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const dateTimeLocal = (date = new Date()) => {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const rateStatus = (rate, code) => rate
  ? `1 ${escapeHtml(code)} ≈ NT$ ${Number(rate.rate).toFixed(4)}・${escapeHtml(rate.updatedAt?.slice(0, 10) || '')}${rate.stale ? '（離線快取）' : ''}`
  : '參考匯率暫不可用，旅程仍可記帳；恢復連線後自動換算。';
const esunRateUrl = (code) =>
  `https://www.esunbank.com/zh-tw/personal/deposit/rate/forex/foreign-exchange-rates?currency=${encodeURIComponent(code)}`;
function planRateStatus(bankQuote, fallbackRate, code, pending) {
  if (code === 'TWD') return '台幣旅程無須換匯。';
  if (pending) return '正在取得玉山匯率…';
  const selected = bankQuote
    ? { label: '玉山匯率', rate: bankQuote.rate, updatedAt: bankQuote.quotedAt }
    : fallbackRate
      ? { label: '參考匯率（玉山暫不可用）', ...fallbackRate }
      : null;
  return selected
    ? `${selected.label}：1 ${code} = NT$ ${Number(selected.rate).toFixed(4)} · ${selected.updatedAt?.slice(0, 10) || '日期未提供'}`
    : '玉山銀行與參考匯率暫不可用。';
}
function exchangeComparison(values, rate, pending = false) {
  if (values.currencyCode === 'TWD') return '台幣旅程不需換匯比較。';
  if (!(values.cashCostTwd > 0)) return '填入實際換匯花費的台幣，即可比較玉山牌告可換多少外幣。';
  if (!(values.exchangedCashAmount > 0)) return '請同時填入已換外幣與實際花費的台幣。';
  if (pending) return '正在試算同額台幣可換多少外幣…';
  if (!rate) return '匯率暫不可用，稍後重新開啟設定即可重試。';
  const compared = compareCashExchange(
    values.cashCostTwd, values.exchangedCashAmount, rate.rate, values.currencyCode,
  );
  if (!compared) return '暫時無法試算換匯差額。';
  return {
    summary: `當前 ${values.currencyCode} ${money(compared.bankAmount, values.currencyCode)} = NT$${money(values.cashCostTwd, 'TWD')}`,
    label: compared.difference > 0 ? `多換了 ${values.currencyCode} `
      : compared.difference < 0 ? `少換了 ${values.currencyCode} ` : '換得金額相同。',
    amount: compared.difference === 0 ? null
      : money(Math.abs(compared.difference), values.currencyCode),
  };
}
function renderExchangeComparison(target, comparison) {
  if (typeof comparison === 'string') {
    target.textContent = comparison;
    return;
  }
  const summary = document.createElement('span');
  summary.textContent = comparison.summary;
  const lastLine = document.createElement('span');
  lastLine.className = 'travel-exchange-difference';
  lastLine.textContent = comparison.label;
  if (comparison.amount !== null) {
    const amount = document.createElement('strong');
    amount.textContent = comparison.amount;
    lastLine.append(amount, document.createTextNode('。'));
  }
  target.replaceChildren(summary, lastLine);
}

function planFields(plan, prefix = 'travel', lockDatesAndCurrency = false) {
  const today = localDay();
  return `
    <label>旅程名稱<input name="name" type="text" maxlength="80" value="${escapeHtml(plan?.name || '')}" placeholder="例如 東京五日" required /></label>
    <div class="travel-form-pair">
      <label>出發日期<span class="travel-date-control"><input name="startsOn" type="date" value="${plan?.starts_on || today}" ${lockDatesAndCurrency ? 'readonly' : ''} required /></span></label>
      <label>回國日期<span class="travel-date-control"><input name="endsOn" type="date" value="${plan?.ends_on || dateAfter(today, 4)}" ${lockDatesAndCurrency ? 'readonly' : ''} required /></span></label>
    </div>
    <label>旅遊幣別<select name="${lockDatesAndCurrency ? 'currencyDisplay' : 'currencyCode'}" ${lockDatesAndCurrency ? 'disabled' : ''}>${currencyOptions(plan?.currency_code)}</select>
      ${lockDatesAndCurrency ? `<input type="hidden" name="currencyCode" value="${plan.currency_code}" />` : ''}</label>
    <label>總開銷扣打
      <input name="budgetAmount" type="number" min="0.01" step="any" inputmode="decimal" value="${plan?.budget_amount ?? ''}" placeholder="例如 50000" required />
      <small id="${prefix}-budget-twd">（換算中）</small>
    </label>
    <div class="travel-form-pair">
      <label>已換好的現金<input name="exchangedCashAmount" type="number" min="0" step="any" inputmode="decimal" value="${plan?.exchanged_cash_amount || ''}" placeholder="沒有則留空" /></label>
      <label>兌換使用的台幣<input name="cashCostTwd" type="number" min="0" step="any" inputmode="decimal" value="${plan?.cash_cost_twd || ''}" placeholder="沒有則留空" /></label>
    </div>
    <p class="travel-rate-note travel-rate-announcement"><span id="${prefix}-rate-status">正在取得玉山匯率…</span>
      <a id="${prefix}-bank-link" href="${esunRateUrl(plan?.currency_code || 'JPY')}" target="_blank" rel="noopener noreferrer">玉山牌告</a></p>
    <p class="travel-rate-note travel-bank-comparison" id="${prefix}-bank-comparison">填入換匯金額後顯示比較。</p>
    <p class="travel-rate-note">已換現金按實際成本換算；其餘金額按上方匯率估算。</p>
    ${lockDatesAndCurrency ? '<p class="travel-rate-note">已有旅遊記帳，日期與幣別不可更改。</p>' : ''}`;
}

function planValues(form) {
  const data = new FormData(form);
  return {
    name: String(data.get('name') || '').trim(),
    startsOn: String(data.get('startsOn') || ''),
    endsOn: String(data.get('endsOn') || ''),
    currencyCode: String(data.get('currencyCode') || ''),
    budgetAmount: Number(data.get('budgetAmount')),
    exchangedCashAmount: Number(data.get('exchangedCashAmount') || 0),
    cashCostTwd: Number(data.get('cashCostTwd') || 0),
  };
}

function bindPlanPreview(form, prefix, initialRate = null) {
  let currentRate = initialRate;
  let bankQuote = null;
  let bankPending = false;
  let requestNumber = 0;
  let bankRequestNumber = 0;
  const selectedRate = () => bankQuote
    ? { rate: bankQuote.rate, updatedAt: bankQuote.quotedAt, stale: false }
    : currentRate;
  const preview = () => {
    const values = planValues(form);
    const availableRate = bankPending ? null : selectedRate();
    const rate = Number(availableRate?.rate || 0);
    const cashRate = values.exchangedCashAmount > 0
      ? values.cashCostTwd / values.exchangedCashAmount : 0;
    const estimate = rate > 0 && values.budgetAmount > 0
      ? Math.round(Math.min(values.budgetAmount, values.exchangedCashAmount) * cashRate
        + Math.max(0, values.budgetAmount - values.exchangedCashAmount) * rate)
      : null;
    form.querySelector(`#${prefix}-budget-twd`).textContent = `（${twd(estimate)}）`;
    form.querySelector(`#${prefix}-rate-status`).textContent =
      planRateStatus(bankQuote, currentRate, values.currencyCode, bankPending);
    renderExchangeComparison(form.querySelector(`#${prefix}-bank-comparison`),
      exchangeComparison(values, availableRate, bankPending));
    const source = form.querySelector(`#${prefix}-bank-link`);
    source.href = bankQuote || bankPending
      ? esunRateUrl(values.currencyCode) : 'https://www.exchangerate-api.com';
    source.textContent = bankQuote || bankPending ? '玉山牌告' : '參考來源';
  };
  const refreshBank = async () => {
    const number = ++bankRequestNumber;
    bankQuote = null;
    bankPending = true;
    preview();
    const quote = await getEsunSpotSellRate(form.elements.currencyCode.value);
    if (number !== bankRequestNumber) return;
    bankQuote = quote;
    bankPending = false;
    preview();
  };
  const refresh = async () => {
    const number = ++requestNumber;
    const currencyCode = form.elements.currencyCode.value;
    currentRate = null;
    preview();
    void refreshBank();
    const result = await getTravelReferenceRate(currencyCode);
    if (number !== requestNumber) return;
    currentRate = result;
    preview();
  };
  form.addEventListener('input', preview);
  form.elements.currencyCode.addEventListener('change', refresh);
  if (initialRate) preview();
  else void refresh();
  return { getRate: selectedRate, refresh, refreshBank, preview };
}

export async function openTravelManager({ app, ledger, adapter, onEnter, onModalChange }) {
  let trips = [];
  let loadError = '';
  try {
    trips = await adapter.listTravelTrips(ledger.id);
  } catch (error) {
    loadError = error.message;
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'finance-dialog travel-manager-dialog';
  dialog.innerHTML = `<div class="dialog-content">
    <div class="dialog-heading"><div><p class="eyebrow">旅遊帳本</p><h2>出國模式</h2></div>
      <button class="dialog-close" type="button" data-close-travel aria-label="關閉">×</button></div>
    <p class="travel-intro">一趟旅程一個獨立扣打；旅遊開銷不會進入日常帳本。</p>
    ${loadError ? `<p class="form-status" role="alert">${escapeHtml(loadError)}</p>` : `
    <h3>建立旅程</h3>
    <form class="travel-plan-form" id="travel-create-form">
      ${planFields(null, 'travel-create')}
      <p class="form-status" aria-live="polite"></p>
      <button class="small-primary-button" type="submit">建立並進入出國模式</button>
    </form>
    <h3>過去與即將出發的旅程</h3>
    <div class="travel-trip-list">
      ${trips.length ? trips.map((trip) => `<button type="button" data-open-travel-trip="${escapeHtml(trip.id)}">
        <strong>${escapeHtml(trip.name)}</strong>
        <small>${formatTripDateRange(trip)}・${trip.currency_code} ${money(trip.budget_amount, trip.currency_code)}</small>
        <span aria-hidden="true">›</span>
      </button>`).join('') : '<p class="travel-empty">尚未建立旅程。</p>'}
    </div>`}
  </div>`;
  app.append(dialog);
  dialog.addEventListener('close', () => {
    onModalChange(false);
    dialog.remove();
  }, { once: true });
  dialog.querySelector('[data-close-travel]').addEventListener('click', () => dialog.close());
  dialog.querySelectorAll('[data-open-travel-trip]').forEach((button) => button.addEventListener('click', () => {
    const tripId = button.dataset.openTravelTrip;
    dialog.close();
    onModalChange(false, { force: true });
    void onEnter(tripId);
  }));
  const form = dialog.querySelector('#travel-create-form');
  if (form) {
    const rate = bindPlanPreview(form, 'travel-create');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = planValues(form);
      const status = form.querySelector('.form-status');
      const error = validateTravelPlan(values);
      if (error) { status.textContent = error; return; }
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      status.textContent = '正在建立旅程…';
      try {
        const latestRate = rate.getRate();
        const trip = await adapter.createTravelTrip({
          ledgerId: ledger.id, ...values,
          referenceRateTwd: latestRate?.rate ?? null,
          referenceRateUpdatedAt: latestRate?.updatedAt ?? null,
        });
        dialog.close();
        onModalChange(false, { force: true });
        await onEnter(trip.id);
      } catch (saveError) {
        status.textContent = saveError.message;
        button.disabled = false;
      }
    });
  }
  onModalChange(true);
  dialog.showModal();
}

const travelMoney = (amount, code) => `${code} ${money(amount, code)}`;
const formatTripDate = (date) => String(date || '').replaceAll('-', '.');
const formatTripDateRange = (trip) =>
  `${formatTripDate(trip.starts_on)} - ${formatTripDate(trip.ends_on)}`;
const travelEntryMoney = (entry, code) =>
  `${entry.is_reimbursement ? '+' : ''}${travelMoney(entry.amount, code)}`;
const expenseDate = (entry) => String(entry.occurred_at_local || '').slice(0, 10);
const expenseTime = (entry) => String(entry.occurred_at_local || '').slice(11, 16);
const planRate = (trip) => trip.reference_rate_twd || trip.currency_code === 'TWD'
  ? { rate: Number(trip.reference_rate_twd || 1), updatedAt: trip.reference_rate_updated_at, stale: false }
  : null;

export async function renderTravelTrip({
  app, ledger, user, adapter, tripId, onEnter, onExit, onModalChange,
  preloadedTrip = null, preloadedEntries = null,
}) {
  const trip = preloadedTrip
    ?? (await adapter.listTravelTrips(ledger.id)).find((item) => item.id === tripId);
  if (!trip) { await onExit(); return; }
  const entries = preloadedEntries ?? await adapter.listTravelExpenses({ ledgerId: ledger.id, tripId });
  const summary = travelSummary(trip, entries);
  const code = trip.currency_code;
  const existingSearchKeyword = app.querySelector('#travel-expense-search-input')?.value.trim() || '';
  const preserveSearchView = app.querySelector('.travel-home')?.dataset.mobileView === 'search';
  const historyDisplayLimitKey = `daily-ledger-travel-history-display-limit:${trip.id}`;
  const historyDisplayLimitOptions = ['5', '10', '15', 'all'];
  const storedHistoryDisplayLimit = window.localStorage.getItem(historyDisplayLimitKey);
  const historyDisplayLimit = historyDisplayLimitOptions.includes(storedHistoryDisplayLimit)
    ? storedHistoryDisplayLimit : '5';
  const chartColors = [
    '#e07a45', '#3f9ee8', '#e94c64', '#79bf5a',
    '#a274d6', '#e6b83f', '#2db7a3', '#6c72e8',
    '#d86baa', '#9a7152', '#46b8d8', '#a7bf45',
  ];
  const categoryBreakdown = [...new Set(entries.map((entry) => entry.category_name))]
    .map((name, index) => ({
      id: name,
      name,
      color: chartColors[index % chartColors.length],
      amount: entries.filter((entry) => entry.category_name === name)
        .reduce((total, entry) => total
          + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0),
    }))
    .filter((category) => category.amount > 0)
    .sort((left, right) => right.amount - left.amount);
  const chartExpenseTotal = categoryBreakdown.reduce((total, category) => total + category.amount, 0);
  let chartCursor = 0;
  const chartSegments = categoryBreakdown.map((category) => {
    const startPercent = chartCursor;
    chartCursor += chartExpenseTotal > 0 ? (category.amount / chartExpenseTotal) * 100 : 0;
    return `${category.color} ${startPercent}% ${chartCursor}%`;
  });
  const pieBackground = chartSegments.length
    ? `conic-gradient(${chartSegments.join(', ')})`
    : 'conic-gradient(#cbd8e2 0 100%)';
  const chartLegend = categoryBreakdown.map((category) => `
    <li class="chart-legend-item" data-travel-category="${escapeHtml(category.id)}" tabindex="0"
      aria-expanded="false" aria-controls="travel-chart-category-popover"
      aria-label="${escapeHtml(category.name)}，${travelMoney(category.amount, code)}，長按查看細項">
      <span class="legend-color" style="background:${category.color}"></span>
      <span>${escapeHtml(category.name)}</span>
      <strong>${Math.round((category.amount / chartExpenseTotal) * 100)}%</strong>
      <small>${travelMoney(category.amount, code)}</small>
    </li>`).join('');
  const expenseItemsFor = (method) => entries
    .filter((entry) => entry.payment_method === method)
    .map((entry) => ({
      name: entry.is_reimbursement ? `${entry.item_name}（收回款）` : entry.item_name,
      amount: (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0),
      date: expenseDate(entry),
      time: expenseTime(entry),
    }))
    .sort((left, right) => `${right.date}T${right.time}`.localeCompare(`${left.date}T${left.time}`));
  const cashItems = expenseItemsFor('cash');
  const creditCardItems = expenseItemsFor('credit_card');
  const categoryNames = ledger.categories
    .filter((category) => !category.retiredAt && category.name.trim() !== '投資')
    .map((category) => category.name);
  if (!categoryNames.includes('其他')) categoryNames.push('其他');
  const categories = categoryNames.map((name) =>
    `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  const quickEntryTemplates = buildExpenseTemplates(entries
    .filter((entry) => categoryNames.includes(entry.category_name))
    .map((entry) => ({
      ...entry, category_id: entry.category_name, occurred_at: entry.occurred_at_local,
    })));
  const today = localDay();
  const defaultDay = today < trip.starts_on ? trip.starts_on : today > trip.ends_on ? trip.ends_on : today;
  const defaultDateTime = defaultDay === today ? dateTimeLocal() : `${defaultDay}T12:00`;
  const userName = String(user.email || '我');
  const historyByDay = new Map();
  [...entries]
    .sort((left, right) => String(right.occurred_at_local).localeCompare(String(left.occurred_at_local)))
    .forEach((entry) => {
    const date = expenseDate(entry);
    if (!historyByDay.has(date)) historyByDay.set(date, []);
    historyByDay.get(date).push(entry);
  });
  const history = [...historyByDay].map(([date, dayEntries], dayIndex) => {
    const signedAmount = (entry) => (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0);
    const dayTotal = dayEntries.reduce((total, entry) => total + signedAmount(entry), 0);
    const cashTotal = dayEntries.filter((entry) => entry.payment_method === 'cash')
      .reduce((total, entry) => total + signedAmount(entry), 0);
    const creditCardTotal = dayEntries.filter((entry) => entry.payment_method === 'credit_card')
      .reduce((total, entry) => total + signedAmount(entry), 0);
    const weekday = new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', weekday: 'short',
    }).format(new Date(`${date}T12:00:00+08:00`));
    return `<details class="day-expense-group travel-day-group" data-travel-history-index="${dayIndex}" ${historyDisplayLimit !== 'all' && dayIndex >= Number(historyDisplayLimit) ? 'hidden' : ''}>
      <summary class="day-expense-summary">
        <span class="day-summary-date">
          <time datetime="${escapeHtml(date)}">${escapeHtml(date.replaceAll('-', '/'))}</time>
          <small>${escapeHtml(weekday)}・${dayEntries.length} 筆</small>
        </span>
        <span class="day-payment-total day-total total-${dayTotal >= 1000 ? 'red' : dayTotal > 350 ? 'blue' : dayTotal > 150 ? 'green' : 'white'}"><small>總開銷</small><strong>${money(dayTotal, code)}</strong></span>
        <span class="day-payment-total"><small>現金</small><strong>${money(cashTotal, code)}</strong></span>
        <span class="day-payment-total"><small>信用卡</small><strong>${money(creditCardTotal, code)}</strong></span>
        <span class="day-summary-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="day-expense-list">
        ${dayEntries.map((entry) => `<div class="day-expense-row travel-day-expense-row">
          <button type="button" class="day-expense-entry" data-edit-travel-entry="${escapeHtml(entry.id)}" aria-label="編輯旅遊開銷：${escapeHtml(entry.item_name)}">
            <span class="entry-date"><time>${escapeHtml(expenseTime(entry))}</time></span>
            <span class="entry-detail"><strong>${travelEntryMoney(entry, code)}・${escapeHtml(entry.item_name)}</strong>
              <small>${escapeHtml(entry.category_name)}・${entry.payment_method === 'cash' ? '現金' : '信用卡'}${entry.is_reimbursement ? '・收回款' : ''}</small></span>
          </button>
          <button class="expense-entry-delete" type="button" data-delete-travel-entry="${escapeHtml(entry.id)}" aria-label="刪除旅遊開銷：${escapeHtml(entry.item_name)}" title="刪除這筆開銷"><span aria-hidden="true">🗑</span></button>
        </div>`).join('')}
      </div>
    </details>`;
  }).join('');
  const remainingTone = summary.remaining < 0 ? ' is-over-budget' : '';
  const convertedSpent = summary.spentTwd == null
    ? '（台幣換算中）' : `（${twd(summary.spentTwd)}）`;
  const convertedBudget = summary.budgetTwd == null
    ? '（台幣換算中）' : `（${twd(summary.budgetTwd)}）`;
  const dailyLabel = summary.remainingDays > 0
    ? travelMoney(summary.dailyAvailable, code)
    : '旅程已結束';
  const dailyTwdLabel = summary.dailyAvailableTwd === null
    ? '' : `約 NT$ ${money(summary.dailyAvailableTwd, 'TWD')}`;
  const rate = planRate(trip);

  app.innerHTML = `
    <main class="ledger-home travel-home" data-trip-id="${escapeHtml(trip.id)}">
      <header class="top-bar travel-top-bar">
        <div><p class="eyebrow">出國模式・${escapeHtml(code)}</p><h1>${escapeHtml(trip.name)}</h1>
          <small>${formatTripDateRange(trip)}</small></div>
        <button class="travel-header-button" id="travel-manager-button" type="button">切換旅程</button>
        <button class="travel-header-button" id="travel-exit-button" type="button">日常記帳</button>
      </header>

      <section class="quick-entry-panel travel-quick-entry" aria-label="旅遊快速記帳">
        <p class="eyebrow">旅遊快速記帳</p>
        <form class="expense-form" id="travel-expense-form">
          <label>金額（${code}）
            <span class="expense-amount-control">
              <input name="amount" type="text" inputmode="${currencyDigits(code) === 0 ? 'numeric' : 'decimal'}" placeholder="${currencyDigits(code) === 0 ? '例如 39+100' : '例如 3.5+1.2'}" aria-describedby="travel-amount-result" required />
              <button type="button" id="travel-append-amount-plus" aria-label="再加一筆金額">＋</button>
            </span>
            <small class="expense-amount-result" id="travel-amount-result" aria-live="polite"></small>
          </label>
          <div class="payment-method-controls">
            <fieldset class="payment-method-fieldset" aria-label="付款方式">
              <label><input type="radio" name="paymentMethod" value="cash" checked /> 現金</label>
              <label><input type="radio" name="paymentMethod" value="credit_card" /> 信用卡</label>
            </fieldset>
            <label class="reimbursement-toggle">
              <input name="isReimbursement" type="checkbox" />
              <span>收回款</span>
            </label>
          </div>
          <section class="smart-suggestions" id="travel-smart-suggestions" ${quickEntryTemplates.length ? '' : 'hidden'} aria-label="常用旅遊記帳紀錄">
            <div class="smart-suggestions-heading">
              <strong id="travel-suggestions-title">常用紀錄</strong>
              <small>點一下自動帶入</small>
            </div>
            <div class="smart-suggestion-list" id="travel-suggestion-list"></div>
          </section>
          <label>項目名稱<input name="itemName" type="text" maxlength="100" placeholder="例如 晚餐" required /></label>
          <label>分類<select name="categoryName">${categories}</select></label>
          <label class="expense-datetime-field">日期與時間
            <span class="expense-datetime-control">
              <input name="occurredAtLocal" type="datetime-local" min="${trip.starts_on}T00:00" max="${trip.ends_on}T23:59" value="${defaultDateTime}" required />
            </span>
          </label>
          <p class="form-status" aria-live="polite"></p>
          <button class="small-primary-button" type="submit">儲存旅遊開銷</button>
        </form>
      </section>

      <section class="daily-living-budget-panel" aria-label="旅遊每日可花">
        <aside class="daily-living-budget${remainingTone}">
          <div><span>每日還可花</span><span class="travel-daily-available"><strong>${dailyLabel}</strong>
            ${dailyTwdLabel ? `<small aria-label="每日可花台幣估值">${dailyTwdLabel}</small>` : ''}</span></div>
          <small>扣打 ${travelMoney(summary.budget, code)}・已花 ${travelMoney(summary.spent, code)}
            ${summary.remainingDays ? `・剩 ${summary.remainingDays} 天` : ''}</small>
        </aside>
      </section>

      <section class="history-panel travel-history" aria-label="旅遊開銷紀錄">
        <div class="history-heading travel-history-heading">
          <p class="eyebrow">開銷紀錄</p>
          <button class="history-search-button" type="button" id="open-travel-expense-search" aria-label="搜尋這趟旅程的開銷">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.5" /><path d="m16 16 4.2 4.2" /></svg>
            <span>搜尋</span>
          </button>
          <label class="history-limit-control">顯示
            <select id="travel-history-display-limit" aria-label="顯示最近幾天的旅遊開銷紀錄">
              <option value="5" ${historyDisplayLimit === '5' ? 'selected' : ''}>最近 5 天</option>
              <option value="10" ${historyDisplayLimit === '10' ? 'selected' : ''}>最近 10 天</option>
              <option value="15" ${historyDisplayLimit === '15' ? 'selected' : ''}>最近 15 天</option>
              <option value="all" ${historyDisplayLimit === 'all' ? 'selected' : ''}>全部</option>
            </select>
          </label>
        </div>
        <div class="history-list" id="travel-history-list">
          ${history || '<p class="travel-empty">這趟旅程尚未記帳。</p>'}
        </div>
      </section>

      <section class="expense-search-page travel-expense-search-page" id="travel-expense-search-page" aria-label="搜尋這趟旅程的開銷">
        <header class="expense-search-heading">
          <button class="expense-search-back" type="button" id="close-travel-expense-search" aria-label="返回開銷紀錄">‹</button>
          <div>
            <p class="eyebrow">${escapeHtml(trip.name)}</p>
            <h1>搜尋開銷</h1>
            <p>搜尋這趟旅程的項目名稱或細項。</p>
          </div>
        </header>
        <section class="expense-search-results-section" aria-labelledby="travel-expense-search-results-title">
          <p class="expense-search-results-title" id="travel-expense-search-results-title">結果</p>
          <div class="expense-search-results" id="travel-expense-search-results" aria-live="polite">
            <p class="expense-search-empty">輸入關鍵字開始搜尋，例如「晚餐」。</p>
          </div>
        </section>
        <form class="expense-search-form" id="travel-expense-search-form" role="search">
          <label class="sr-only" for="travel-expense-search-input">搜尋這趟旅程的開銷</label>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.5" /><path d="m16 16 4.2 4.2" /></svg>
          <input id="travel-expense-search-input" type="search" name="keyword" autocomplete="off" enterkeyhint="search" placeholder="搜尋項目名稱或細項" />
          <button class="expense-search-clear" type="button" id="clear-travel-expense-search" aria-label="清除搜尋關鍵字" hidden>×</button>
        </form>
      </section>

      <section class="summary-panel travel-summary" aria-label="旅程帳務摘要">
        <div><span>旅遊總扣打</span><strong>${travelMoney(summary.budget, code)}</strong><small>${convertedBudget}</small></div>
        <div class="summary-expense-trigger" data-travel-payment-method="cash" role="button" tabindex="0" aria-label="現金開銷 ${travelMoney(summary.cash, code)}，長按半秒查看清單" aria-expanded="false" aria-controls="travel-cash-popover"><span>現金開銷</span><strong>${travelMoney(summary.cash, code)}</strong></div>
        <div class="summary-expense-trigger" data-travel-payment-method="credit_card" role="button" tabindex="0" aria-label="信用卡開銷 ${travelMoney(summary.creditCard, code)}，長按半秒查看清單" aria-expanded="false" aria-controls="travel-credit-card-popover"><span>信用卡開銷</span><strong>${travelMoney(summary.creditCard, code)}</strong></div>
        <div><span>總開銷</span><strong>${travelMoney(summary.spent, code)}</strong><small>${convertedSpent}</small></div>
        <div class="chart-category-popover summary-expense-popover" id="travel-cash-popover" role="dialog" aria-label="旅程現金開銷清單" hidden></div>
        <div class="chart-category-popover summary-expense-popover" id="travel-credit-card-popover" role="dialog" aria-label="旅程信用卡開銷清單" hidden></div>
      </section>

      <section class="travel-balance${remainingTone}" aria-label="旅程剩餘扣打">
        <div><strong>旅程剩餘扣打</strong><b>${travelMoney(summary.remaining, code)}</b></div>
        <small>總開銷扣打 ${travelMoney(summary.budget, code)} − 現金 ${travelMoney(summary.cash, code)} − 信用卡 ${travelMoney(summary.creditCard, code)}</small>
      </section>

      <section class="chart-panel travel-chart-panel" aria-label="旅程開銷分類圓餅圖">
        <div class="chart-heading"><p class="eyebrow">旅遊總覽</p><span>分類占比・長按分類看明細</span></div>
        <div class="chart-body">
          <div class="expense-pie" role="img" aria-label="旅程分類圓餅圖" style="background:${pieBackground}">
            <div><span>旅程開銷</span><strong>${travelMoney(chartExpenseTotal, code)}</strong></div>
          </div>
          <div class="chart-legend-wrap">
            <ul class="chart-legend">${chartLegend || '<li class="empty-chart">新增旅遊開銷後會顯示分類占比</li>'}</ul>
            <div class="chart-category-popover" id="travel-chart-category-popover" role="dialog" aria-label="旅遊分類開銷細項" hidden></div>
          </div>
        </div>
      </section>

      <section class="travel-settings-entry"><button type="button" id="travel-settings-button">旅程設定・修改扣打與已換現金 ›</button></section>
      <p class="travel-rate-source">旅程記錄匯率：${rateStatus(rate, code)}</p>

      <dialog class="finance-dialog travel-settings-dialog" id="travel-settings-dialog">
        <div class="dialog-content">
          <div class="dialog-heading"><div><p class="eyebrow">${escapeHtml(trip.name)}</p><h2>旅程設定</h2></div>
            <button class="dialog-close" type="button" data-close-dialog aria-label="關閉">×</button></div>
          <form class="travel-plan-form" id="travel-settings-form">
            ${planFields(trip, 'travel-settings', entries.length > 0)}
            <p class="form-status" aria-live="polite"></p>
            <button class="small-primary-button" type="submit">儲存旅程設定</button>
          </form>
        </div>
      </dialog>
      <dialog class="finance-dialog travel-edit-dialog" id="travel-edit-dialog">
        <div class="dialog-content">
          <div class="dialog-heading"><div><p class="eyebrow">旅遊開銷</p><h2>編輯紀錄</h2></div>
            <button class="dialog-close" type="button" data-close-dialog aria-label="關閉">×</button></div>
          <form class="travel-plan-form" id="travel-edit-form">
            <input type="hidden" name="entryId" />
            <label>項目名稱<input name="itemName" type="text" maxlength="100" required /></label>
            <label>金額（${code}）<input name="amount" type="number" min="0.01" step="${currencyDigits(code) === 0 ? 1 : '0.01'}" required /></label>
            <label>分類<select name="categoryName">${categories}</select></label>
            <label>付款方式<select name="paymentMethod"><option value="cash">現金</option><option value="credit_card">信用卡</option></select></label>
            <label class="expense-datetime-field">日期與時間
              <span class="expense-datetime-control">
                <input name="occurredAtLocal" type="datetime-local" min="${trip.starts_on}T00:00" max="${trip.ends_on}T23:59" required />
              </span>
            </label>
            <label>細項<textarea name="itemDetail" maxlength="200" rows="3"></textarea></label>
            <label class="reimbursement-edit-toggle">
              <input name="isReimbursement" type="checkbox" />
              <span>收回款</span>
            </label>
            <p class="form-status" aria-live="polite"></p>
            <div class="travel-edit-actions">
              <button class="fixed-rule-delete" type="button" id="travel-delete-entry">刪除</button>
              <button class="small-primary-button" type="submit">儲存變更</button>
            </div>
          </form>
        </div>
      </dialog>
    </main>`;

  const rerender = async (nextTrip = trip, nextEntries = entries) => {
    onModalChange(false, { force: true });
    await renderTravelTrip({
      app, ledger, user, adapter, tripId, onEnter, onExit, onModalChange,
      preloadedTrip: nextTrip, preloadedEntries: nextEntries,
    });
  };
  const openDialog = (dialog) => {
    onModalChange(true);
    dialog.showModal();
  };
  app.querySelectorAll('.travel-home dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => onModalChange(false));
    dialog.querySelector('[data-close-dialog]').addEventListener('click', () => dialog.close());
  });
  const chartPopover = app.querySelector('#travel-chart-category-popover');
  const categoryTriggers = [...app.querySelectorAll('[data-travel-category]')];
  const paymentPopovers = [
    {
      trigger: app.querySelector('[data-travel-payment-method="cash"]'),
      popover: app.querySelector('#travel-cash-popover'),
      label: '現金開銷',
      total: summary.cash,
      items: cashItems,
    },
    {
      trigger: app.querySelector('[data-travel-payment-method="credit_card"]'),
      popover: app.querySelector('#travel-credit-card-popover'),
      label: '信用卡開銷',
      total: summary.creditCard,
      items: creditCardItems,
    },
  ];
  const closePopover = (trigger, popover) => {
    if (!popover) return;
    popover.hidden = true;
    popover.innerHTML = '';
    trigger?.setAttribute('aria-expanded', 'false');
  };
  const closeAllTravelPopovers = () => {
    closePopover(null, chartPopover);
    categoryTriggers.forEach((item) => item.setAttribute('aria-expanded', 'false'));
    paymentPopovers.forEach(({ trigger, popover }) => closePopover(trigger, popover));
  };
  const openCategoryPopover = (trigger) => {
    const category = categoryBreakdown.find(({ id }) => id === trigger.dataset.travelCategory);
    if (!category || !chartPopover) return;
    closeAllTravelPopovers();
    const categoryEntries = entries
      .filter((entry) => entry.category_name === category.name)
      .sort((left, right) => String(right.occurred_at_local).localeCompare(String(left.occurred_at_local)));
    chartPopover.innerHTML = `
      <div class="chart-category-popover-heading">
        <strong>${escapeHtml(category.name)} <span>${Math.round((category.amount / chartExpenseTotal) * 100)}%</span></strong>
        <b>${travelMoney(category.amount, code)}</b>
      </div>
      <ul>${categoryEntries.map((entry) => `
        <li><span>${escapeHtml(entry.item_name)}${entry.is_reimbursement ? '（收回款）' : ''}</span>
          <b>${entry.is_reimbursement ? '−' : ''}${travelMoney(entry.amount, code)}</b></li>`).join('')
        || '<li class="chart-category-popover-empty">尚無細項</li>'}</ul>`;
    chartPopover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  };
  const openPaymentPopover = ({ trigger, popover, label, total, items }) => {
    if (!trigger || !popover) return;
    closeAllTravelPopovers();
    popover.innerHTML = `
      <div class="chart-category-popover-heading summary-expense-popover-heading">
        <strong>${label} <span>${items.length} 筆</span></strong>
        <b>${travelMoney(total, code)}</b>
      </div>
      <ul>${items.map((item) => `
        <li><span>${escapeHtml(item.name)}${item.date ? `・${item.date.slice(5).replace('-', '/')} ${item.time}` : ''}</span>
          <b>${item.amount < 0 ? '−' : ''}${travelMoney(Math.abs(item.amount), code)}</b></li>`).join('')
        || `<li class="chart-category-popover-empty">尚無${label}</li>`}</ul>`;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  };
  const bindTravelLongPress = (trigger, open, delay) => {
    let timer = null;
    let didLongPress = false;
    let start = null;
    const cancel = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      start = null;
    };
    trigger.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancel();
      didLongPress = false;
      start = { x: event.clientX, y: event.clientY };
      timer = window.setTimeout(() => {
        timer = null;
        didLongPress = true;
        open();
      }, delay);
    });
    trigger.addEventListener('pointermove', (event) => {
      if (start && (Math.abs(event.clientX - start.x) > 10
        || Math.abs(event.clientY - start.y) > 10)) cancel();
    });
    trigger.addEventListener('pointerup', cancel);
    trigger.addEventListener('pointercancel', cancel);
    trigger.addEventListener('pointerleave', cancel);
    trigger.addEventListener('contextmenu', (event) => event.preventDefault());
    trigger.addEventListener('click', (event) => {
      if (didLongPress) {
        didLongPress = false;
        event.preventDefault();
        event.stopPropagation();
      } else if (window.innerWidth >= 900) {
        open();
      }
    });
    trigger.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      open();
    });
  };
  categoryTriggers.forEach((trigger) => bindTravelLongPress(
    trigger, () => openCategoryPopover(trigger), 1000,
  ));
  paymentPopovers.forEach((config) => bindTravelLongPress(
    config.trigger, () => openPaymentPopover(config), 500,
  ));
  chartPopover?.addEventListener('click', (event) => event.stopPropagation());
  paymentPopovers.forEach(({ popover }) => popover?.addEventListener('click', (event) => event.stopPropagation()));
  app.addEventListener('click', (event) => {
    const openPopovers = [chartPopover, ...paymentPopovers.map(({ popover }) => popover)]
      .filter((popover) => popover && !popover.hidden);
    if (openPopovers.some((popover) => popover.contains(event.target))) return;
    const trigger = event.target.closest('[data-travel-category], [data-travel-payment-method]');
    if (!trigger && openPopovers.length) closeAllTravelPopovers();
  });
  app.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllTravelPopovers();
  });
  app.querySelector('#travel-exit-button').addEventListener('click', () => void onExit());
  app.querySelector('#travel-manager-button').addEventListener('click', () =>
    void openTravelManager({ app, ledger, adapter, onEnter, onModalChange }));
  const settingsDialog = app.querySelector('#travel-settings-dialog');
  const settingsForm = app.querySelector('#travel-settings-form');
  const settingsRate = bindPlanPreview(settingsForm, 'travel-settings', rate);
  app.querySelector('#travel-settings-button').addEventListener('click', () => {
    openDialog(settingsDialog);
    void settingsRate.refresh();
  });
  settingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = planValues(settingsForm);
    if (entries.length) {
      values.startsOn = trip.starts_on;
      values.endsOn = trip.ends_on;
      values.currencyCode = trip.currency_code;
    }
    const status = settingsForm.querySelector('.form-status');
    const error = validateTravelPlan(values);
    if (error) { status.textContent = error; return; }
    const button = settingsForm.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      const latestRate = settingsRate.getRate();
      const unchangedCurrency = values.currencyCode === trip.currency_code;
      const updated = await adapter.updateTravelTrip({
        ledgerId: ledger.id, tripId, ...values,
        referenceRateTwd: latestRate?.rate
          ?? (unchangedCurrency ? trip.reference_rate_twd : null),
        referenceRateUpdatedAt: latestRate?.updatedAt
          ?? (unchangedCurrency ? trip.reference_rate_updated_at : null),
      });
      settingsDialog.close();
      await rerender(updated, entries);
    } catch (saveError) {
      status.textContent = saveError.message;
      button.disabled = false;
    }
  });

  const entryForm = app.querySelector('#travel-expense-form');
  const amountInput = entryForm.elements.amount;
  const amountResult = app.querySelector('#travel-amount-result');
  const suggestions = app.querySelector('#travel-smart-suggestions');
  const suggestionsTitle = app.querySelector('#travel-suggestions-title');
  const suggestionList = app.querySelector('#travel-suggestion-list');
  const renderSmartSuggestions = () => {
    const calculated = parseTravelAmountExpression(amountInput.value, code);
    const isAddition = /[+＋]/.test(amountInput.value);
    const matching = findExpenseTemplates(quickEntryTemplates, calculated ?? '', 5);
    amountResult.textContent = isAddition && calculated !== null
      ? `= ${travelMoney(calculated, code)}`
      : isAddition ? '請繼續輸入下一筆金額' : '';
    suggestions.hidden = matching.length === 0;
    suggestionsTitle.textContent = calculated !== null
      ? `符合 ${travelMoney(calculated, code)}` : '常用紀錄';
    suggestionList.innerHTML = matching.map((template) => {
      const index = quickEntryTemplates.indexOf(template);
      const paymentLabel = template.paymentMethod === 'cash' ? '現金' : '信用卡';
      const usageLabel = template.usageCount > 1 ? `${template.usageCount} 次` : '最近';
      return `<button type="button" data-quick-template-index="${index}">
        <span><strong>${travelMoney(template.amount, code)}・${escapeHtml(template.itemName)}</strong>
          <small>${escapeHtml(template.categoryId)}・${paymentLabel}</small></span>
        <em>${usageLabel}</em>
      </button>`;
    }).join('');
  };
  amountInput.addEventListener('input', renderSmartSuggestions);
  app.querySelector('#travel-append-amount-plus').addEventListener('click', () => {
    const current = amountInput.value.trim();
    if (current && !/[+＋]$/.test(current)) {
      amountInput.value = `${current}+`;
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    amountInput.focus();
    amountInput.setSelectionRange(amountInput.value.length, amountInput.value.length);
  });
  suggestionList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-quick-template-index]');
    if (!button) return;
    const template = quickEntryTemplates[Number(button.dataset.quickTemplateIndex)];
    if (!template) return;
    amountInput.value = String(template.amount);
    entryForm.elements.itemName.value = template.itemName;
    entryForm.elements.categoryName.value = template.categoryId;
    entryForm.querySelector(`input[name="paymentMethod"][value="${template.paymentMethod}"]`).checked = true;
    entryForm.elements.isReimbursement.checked = false;
    entryForm.querySelector('.form-status').textContent = `已帶入「${template.itemName}」，可直接儲存或修改。`;
    document.activeElement?.blur();
    renderSmartSuggestions();
  });
  renderSmartSuggestions();
  entryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(entryForm);
    const itemName = String(data.get('itemName') || '').trim();
    const amount = parseTravelAmountExpression(data.get('amount'), code);
    const isReimbursement = data.get('isReimbursement') === 'on';
    const occurredAtLocal = String(data.get('occurredAtLocal') || '');
    const status = entryForm.querySelector('.form-status');
    if (!itemName || amount === null
      || expenseDate({ occurred_at_local: occurredAtLocal }) < trip.starts_on
      || expenseDate({ occurred_at_local: occurredAtLocal }) > trip.ends_on) {
      status.textContent = '請輸入有效金額、名稱及旅程內的日期。';
      return;
    }
    const button = entryForm.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      const created = await adapter.createTravelExpense({
        ledgerId: ledger.id, tripId, itemName, amount,
        categoryName: String(data.get('categoryName')),
        paymentMethod: String(data.get('paymentMethod')),
        occurredAtLocal, isReimbursement,
      });
      await rerender(trip, [created, ...entries]
        .sort((left, right) => String(right.occurred_at_local).localeCompare(String(left.occurred_at_local))));
    } catch (saveError) {
      status.textContent = saveError.message;
      button.disabled = false;
    }
  });

  const editDialog = app.querySelector('#travel-edit-dialog');
  const editForm = app.querySelector('#travel-edit-form');
  const editStatus = editForm.querySelector('.form-status');
  const findSelectedEntry = () => entries.find((entry) => entry.id === editForm.elements.entryId.value);
  const openTravelEntryEditor = (entry) => {
    if (!entry) return;
    editForm.elements.entryId.value = entry.id;
    editForm.elements.itemName.value = entry.item_name;
    editForm.elements.amount.value = entry.amount;
    const categorySelect = editForm.elements.categoryName;
    if (![...categorySelect.options].some((option) => option.value === entry.category_name)) {
      categorySelect.add(new Option(entry.category_name, entry.category_name));
    }
    categorySelect.value = entry.category_name;
    editForm.elements.paymentMethod.value = entry.payment_method;
    editForm.elements.occurredAtLocal.value = String(entry.occurred_at_local).slice(0, 16);
    editForm.elements.itemDetail.value = entry.item_detail || '';
    editForm.elements.isReimbursement.checked = entry.is_reimbursement === true;
    editStatus.textContent = '';
    openDialog(editDialog);
  };
  app.querySelectorAll('[data-edit-travel-entry]').forEach((button) => button.addEventListener('click', () => {
    openTravelEntryEditor(entries.find((item) => item.id === button.dataset.editTravelEntry));
  }));
  const historyDisplayLimitSelect = app.querySelector('#travel-history-display-limit');
  const travelHistoryRows = [...app.querySelectorAll('[data-travel-history-index]')];
  const applyTravelHistoryDisplayLimit = (limit) => {
    travelHistoryRows.forEach((row, index) => {
      row.hidden = limit !== 'all' && index >= Number(limit);
    });
  };
  historyDisplayLimitSelect.addEventListener('change', () => {
    const limit = historyDisplayLimitOptions.includes(historyDisplayLimitSelect.value)
      ? historyDisplayLimitSelect.value : '5';
    window.localStorage.setItem(historyDisplayLimitKey, limit);
    applyTravelHistoryDisplayLimit(limit);
  });

  const travelSearchInput = app.querySelector('#travel-expense-search-input');
  const travelSearchResults = app.querySelector('#travel-expense-search-results');
  const travelSearchResultsTitle = app.querySelector('#travel-expense-search-results-title');
  const travelSearchClear = app.querySelector('#clear-travel-expense-search');
  let matchingTravelSearchEntries = [];
  let travelSearchTimer = null;
  const resetTravelSearchResults = () => {
    matchingTravelSearchEntries = [];
    travelSearchResultsTitle.textContent = '結果';
    travelSearchResults.innerHTML = '<p class="expense-search-empty">輸入關鍵字開始搜尋，例如「晚餐」。</p>';
  };
  const runTravelSearch = () => {
    const keyword = travelSearchInput.value.trim().toLocaleLowerCase('zh-TW');
    travelSearchClear.hidden = !keyword;
    if (!keyword) {
      resetTravelSearchResults();
      return;
    }
    matchingTravelSearchEntries = entries
      .filter((entry) => [entry.item_name, entry.item_detail]
        .some((value) => String(value ?? '').toLocaleLowerCase('zh-TW').includes(keyword)))
      .sort((left, right) => String(right.occurred_at_local).localeCompare(String(left.occurred_at_local)));
    travelSearchResultsTitle.textContent = matchingTravelSearchEntries.length
      ? `結果・${matchingTravelSearchEntries.length} 筆` : '結果';
    if (!matchingTravelSearchEntries.length) {
      travelSearchResults.innerHTML = `<p class="expense-search-empty">找不到包含「${escapeHtml(travelSearchInput.value.trim())}」的開銷。</p>`;
      return;
    }
    travelSearchResults.innerHTML = matchingTravelSearchEntries.map((entry, index) => `
      <button class="expense-search-result" type="button" data-travel-search-result-index="${index}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l3 3v15H6zM15 3v4h4M9 12h6M9 16h6" /></svg>
        <span>
          <strong>${escapeHtml(entry.item_name)}</strong>
          <small>${escapeHtml(expenseDate(entry).replaceAll('-', '/'))}・${travelEntryMoney(entry, code)}・${escapeHtml(entry.category_name)}・${entry.payment_method === 'cash' ? '現金' : '信用卡'}${entry.is_reimbursement ? '・收回款' : ''}</small>
        </span>
        <b aria-hidden="true">›</b>
      </button>`).join('');
  };
  const openTravelSearch = () => {
    app.querySelector('.travel-home').dataset.mobileView = 'search';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.requestAnimationFrame(() => travelSearchInput.focus());
  };
  const closeTravelSearch = () => {
    app.querySelector('.travel-home').dataset.mobileView = 'main';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  app.querySelector('#open-travel-expense-search').addEventListener('click', openTravelSearch);
  app.querySelector('#close-travel-expense-search').addEventListener('click', closeTravelSearch);
  app.querySelector('#travel-expense-search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (travelSearchTimer !== null) window.clearTimeout(travelSearchTimer);
    runTravelSearch();
  });
  travelSearchInput.addEventListener('input', () => {
    if (travelSearchTimer !== null) window.clearTimeout(travelSearchTimer);
    travelSearchClear.hidden = !travelSearchInput.value.trim();
    travelSearchTimer = window.setTimeout(runTravelSearch, 180);
  });
  travelSearchClear.addEventListener('click', () => {
    if (travelSearchTimer !== null) window.clearTimeout(travelSearchTimer);
    travelSearchInput.value = '';
    travelSearchClear.hidden = true;
    resetTravelSearchResults();
    travelSearchInput.focus();
  });
  travelSearchResults.addEventListener('click', (event) => {
    const result = event.target.closest('[data-travel-search-result-index]');
    if (!result) return;
    openTravelEntryEditor(matchingTravelSearchEntries[Number(result.dataset.travelSearchResultIndex)]);
  });
  if (preserveSearchView) {
    app.querySelector('.travel-home').dataset.mobileView = 'search';
    if (existingSearchKeyword) {
      travelSearchInput.value = existingSearchKeyword;
      runTravelSearch();
    }
  }
  app.querySelectorAll('[data-delete-travel-entry]').forEach((button) => button.addEventListener('click', async () => {
    const entry = entries.find((item) => item.id === button.dataset.deleteTravelEntry);
    if (!entry || !window.confirm(`確定刪除「${entry.item_name}」這筆旅遊開銷？`)) return;
    button.disabled = true;
    try {
      await adapter.deleteTravelExpense({ ledgerId: ledger.id, tripId, entryId: entry.id });
      await rerender(trip, entries.filter((item) => item.id !== entry.id));
    } catch (deleteError) {
      button.disabled = false;
      window.alert(deleteError.message);
    }
  }));
  editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const original = findSelectedEntry();
    if (!original) return;
    const data = new FormData(editForm);
    const itemName = String(data.get('itemName') || '').trim();
    const amount = Number(data.get('amount'));
    const occurredAtLocal = String(data.get('occurredAtLocal') || '');
    if (!itemName || !Number.isFinite(amount) || amount <= 0
      || occurredAtLocal.slice(0, 10) < trip.starts_on
      || occurredAtLocal.slice(0, 10) > trip.ends_on) {
      editStatus.textContent = '請輸入有效金額、名稱及旅程內的日期。';
      return;
    }
    const button = editForm.querySelector('button[type="submit"]');
    button.disabled = true;
    editStatus.textContent = '正在儲存…';
    try {
      const updated = await adapter.updateTravelExpense({
        ledgerId: ledger.id, tripId, entryId: original.id, itemName, amount,
        itemDetail: String(data.get('itemDetail') || ''),
        categoryName: String(data.get('categoryName')),
        paymentMethod: String(data.get('paymentMethod')),
        occurredAtLocal, isReimbursement: data.get('isReimbursement') === 'on',
      });
      editDialog.close();
      await rerender(trip, entries.map((entry) => entry.id === updated.id ? updated : entry)
        .sort((left, right) => String(right.occurred_at_local).localeCompare(String(left.occurred_at_local))));
    } catch (saveError) {
      editStatus.textContent = saveError.message;
      button.disabled = false;
    }
  });
  app.querySelector('#travel-delete-entry').addEventListener('click', async () => {
    const entry = findSelectedEntry();
    if (!entry || !window.confirm(`確定刪除「${entry.item_name}」這筆旅遊開銷？`)) return;
    const button = app.querySelector('#travel-delete-entry');
    button.disabled = true;
    try {
      await adapter.deleteTravelExpense({ ledgerId: ledger.id, tripId, entryId: entry.id });
      editDialog.close();
      await rerender(trip, entries.filter((item) => item.id !== entry.id));
    } catch (deleteError) {
      editStatus.textContent = deleteError.message;
      button.disabled = false;
    }
  });

  if (today <= trip.ends_on && code !== 'TWD') {
    const currentView = app.querySelector('.travel-home');
    void getPreferredTravelRate(code).then(async (freshRate) => {
      if (!freshRate || app.querySelector('.travel-home') !== currentView
        || app.querySelector('.travel-home dialog[open]')) return;
      if (Number(trip.reference_rate_twd) === freshRate.rate
        && Date.parse(trip.reference_rate_updated_at) === Date.parse(freshRate.updatedAt)) return;
      try {
        const updated = await adapter.updateTravelTripRate({
          ledgerId: ledger.id, tripId, rate: freshRate.rate, updatedAt: freshRate.updatedAt,
        });
        if (!updated || app.querySelector('.travel-home') !== currentView) return;
        const hasDraft = Boolean(app.querySelector('#travel-expense-form [name="amount"]')?.value
          || app.querySelector('#travel-expense-form [name="itemName"]')?.value
          || app.querySelector('#travel-expense-form [name="isReimbursement"]')?.checked
          || app.querySelector('#travel-expense-form [name="paymentMethod"][value="credit_card"]')?.checked
          || app.querySelector('#travel-expense-form [name="occurredAtLocal"]')?.value !== defaultDateTime
          || app.querySelector('.travel-home dialog[open]'));
        if (!hasDraft) await rerender(updated, entries);
      } catch (_error) {
        // The stored rate remains available when the network is interrupted.
      }
    });
  }
}
