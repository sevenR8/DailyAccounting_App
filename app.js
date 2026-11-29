import { LedgerModule } from './ledger-module.js?v=44';
import { calculateDailyLivingBudget, calculateFinancialSummary, livingExpenseSpentTotal } from './financial-summary.js?v=51';
import { openTravelManager, renderTravelTrip } from './travel-view.js?v=11';
import { parseAmountExpression, parseSignedAmountExpression } from './amount-expression.js?v=45';
import {
  buildExpenseTemplates,
  dailyExpenseTotalTone,
  findExpenseTemplates,
  groupExpenseEntriesByDay,
  inferFrequentPaymentMethod,
} from './daily-history.js?v=46';
import {
  accountingPeriodFromStart,
  compareExpenseTotals,
  receivedAtForAccountingPeriod,
  scheduledDateInAccountingPeriod,
  shiftAccountingPeriodStart,
} from './accounting-period.js?v=46';
import {
  buildExpenseAnalysis,
  countryBaselinesFromSettings,
  DEFAULT_MERCHANT_GROUPS,
  identifyMerchant,
} from './expense-analysis.js?v=61';
import {
  annualForecastDisplayValues,
  buildAnnualFinancialForecast,
  recentVariableSpending,
} from './annual-forecast.js?v=9';
import {
  advanceRepaymentsInPeriod,
  applyAnalysisExpenseAmounts,
  advancesVisibleInPeriod,
  applyPersonalExpenseAmounts,
  decorateExpenseAdvances,
} from './expense-advance.js?v=58';
import {
  sendMagicLink,
  startGoogleSignIn,
  SupabaseConnection,
  SupabaseLedgerAdapter,
} from './supabase-adapter.js?v=89';

const app = document.querySelector('#app');
const config = window.DAILY_LEDGER_CONFIG ?? {};
const EXPENSE_TIME_REFRESH_INTERVAL = 5 * 60 * 1000;
const HISTORY_DISPLAY_LIMIT_STORAGE_KEY = 'daily-ledger-history-display-limit';
const HISTORY_DISPLAY_LIMIT_OPTIONS = ['5', '10', '15', 'all'];
const LEDGER_VIEW_CACHE_STORAGE_KEY = 'daily-ledger-view-cache-v1';
let cleanupLedgerView = () => {};
let accessTokenRefreshPromise = null;
let ledgerViewInteractionVersion = 0;
let ledgerViewSyncBaseline = 0;
let modalBackgroundScrollY = 0;
let activeLedgerViewData = null;
let ledgerRenderGeneration = 0;
const ACTIVE_TRAVEL_STORAGE_KEY = 'daily-ledger-active-travel-trip';

function setTravelBrowserTheme(isTravel) {
  document.documentElement.classList.toggle('is-travel-mode', isTravel);
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    const dark = meta.media.includes('dark');
    meta.content = isTravel
      ? (dark ? '#0c1824' : '#eaf1f8')
      : (dark ? '#101812' : '#f7f8f3');
  });
}

function readActiveTravelTrip() {
  try {
    return JSON.parse(window.localStorage.getItem(ACTIVE_TRAVEL_STORAGE_KEY) || 'null');
  } catch (_error) {
    return null;
  }
}

function setModalBackgroundLocked(isLocked, { force = false } = {}) {
  const root = document.documentElement;
  if (isLocked) {
    if (root.classList.contains('has-open-modal')) return;
    modalBackgroundScrollY = window.scrollY;
    root.style.setProperty('--modal-scroll-y', `-${modalBackgroundScrollY}px`);
    root.classList.add('has-open-modal');
    return;
  }

  if ((!force && document.querySelector('dialog[open]')) || !root.classList.contains('has-open-modal')) return;
  root.classList.remove('has-open-modal');
  root.style.removeProperty('--modal-scroll-y');
  window.scrollTo(0, modalBackgroundScrollY);
}

const installSwipeBackGesture = ({ gestureTarget, animatedSurface, onBack }) => {
  if (!gestureTarget || !animatedSurface) return;

  const ignoredStartSelector = [
    'input',
    'textarea',
    'select',
    'button',
    'a',
    '[contenteditable="true"]',
    '[data-action="drag-fixed-expense"]',
    '.analysis-table-scroll',
    '[data-horizontal-scroll]',
  ].join(',');
  let startX = null;
  let startY = null;
  let swipeDistance = 0;
  let tracking = false;
  let animationTimer = null;

  const clearSurfaceState = () => {
    if (animationTimer !== null) window.clearTimeout(animationTimer);
    animationTimer = null;
    animatedSurface.classList.remove(
      'is-swipe-backing',
      'is-swipe-resetting',
      'is-swipe-closing',
    );
    animatedSurface.style.removeProperty('--swipe-back-distance');
  };

  const resetTracking = () => {
    startX = null;
    startY = null;
    swipeDistance = 0;
    tracking = false;
  };

  const restoreSurface = () => {
    animatedSurface.classList.remove('is-swipe-backing');
    animatedSurface.classList.add('is-swipe-resetting');
    animatedSurface.style.setProperty('--swipe-back-distance', '0px');
    animationTimer = window.setTimeout(clearSurfaceState, 180);
    resetTracking();
  };

  const startSwipeBack = (event) => {
    const openDialog = event.target.closest('dialog[open]');
    if (
      window.innerWidth >= 900
      || event.touches.length !== 1
      || (openDialog && openDialog !== gestureTarget)
      || event.target.closest(ignoredStartSelector)
    ) return;
    const touch = event.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    swipeDistance = 0;
    tracking = true;
    clearSurfaceState();
  };

  const moveSwipeBack = (event) => {
    if (!tracking || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const horizontalDistance = touch.clientX - startX;
    const verticalDistance = touch.clientY - startY;
    if (
      Math.abs(verticalDistance) > 28
      && Math.abs(verticalDistance) > Math.abs(horizontalDistance)
    ) {
      clearSurfaceState();
      resetTracking();
      return;
    }
    if (horizontalDistance <= 0) return;

    swipeDistance = Math.min(horizontalDistance, window.innerWidth);
    if (swipeDistance > 6 && event.cancelable) event.preventDefault();
    animatedSurface.classList.add('is-swipe-backing');
    animatedSurface.style.setProperty('--swipe-back-distance', `${swipeDistance}px`);
  };

  const finishSwipeBack = () => {
    if (!tracking) return;
    const closeThreshold = Math.min(72, window.innerWidth * 0.22);
    if (swipeDistance < closeThreshold) {
      restoreSurface();
      return;
    }

    animatedSurface.classList.remove('is-swipe-backing');
    animatedSurface.classList.add('is-swipe-closing');
    animatedSurface.style.setProperty('--swipe-back-distance', '105vw');
    animationTimer = window.setTimeout(() => {
      clearSurfaceState();
      resetTracking();
      window.requestAnimationFrame(onBack);
    }, 180);
  };

  const cancelSwipeBack = () => {
    if (tracking) restoreSurface();
  };

  gestureTarget.addEventListener('touchstart', startSwipeBack, { passive: true });
  gestureTarget.addEventListener('touchmove', moveSwipeBack, { passive: false });
  gestureTarget.addEventListener('touchend', finishSwipeBack, { passive: true });
  gestureTarget.addEventListener('touchcancel', cancelSwipeBack, { passive: true });
};

const preventZoomGesture = (event) => {
  if (event.cancelable) event.preventDefault();
};
document.addEventListener('gesturestart', preventZoomGesture, { passive: false });
document.addEventListener('gesturechange', preventZoomGesture, { passive: false });
document.addEventListener('gestureend', preventZoomGesture, { passive: false });
document.addEventListener('touchmove', (event) => {
  if (event.touches.length > 1) preventZoomGesture(event);
}, { passive: false });

function configured() {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  })[character]);
}

function saveSession(session) {
  window.localStorage.setItem('daily-ledger-session', JSON.stringify(session));
}

function readSession() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const fromHash = hash.get('access_token');
  if (fromHash) {
    saveSession({
      accessToken: fromHash,
      refreshToken: hash.get('refresh_token'),
      expiresAt: Number(hash.get('expires_at') || 0),
    });
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const storedSession = window.localStorage.getItem('daily-ledger-session');
  return storedSession ? JSON.parse(storedSession) : null;
}

function sessionUserId(session) {
  try {
    const payload = session?.accessToken?.split('.')[1];
    if (!payload) return null;
    const normalizedPayload = payload.replace(/-/g, '+').replace(/_/g, '/');
    const paddedPayload = normalizedPayload.padEnd(
      normalizedPayload.length + ((4 - (normalizedPayload.length % 4)) % 4),
      '=',
    );
    return JSON.parse(window.atob(paddedPayload)).sub ?? null;
  } catch (error) {
    return null;
  }
}

function readCachedLedgerView(session) {
  try {
    const cachedValue = window.localStorage.getItem(LEDGER_VIEW_CACHE_STORAGE_KEY);
    if (!cachedValue) return null;
    const cachedLedgerView = JSON.parse(cachedValue);
    const userId = sessionUserId(session);
    if (!userId || cachedLedgerView.userId !== userId) return null;
    if (!cachedLedgerView.ledger || !cachedLedgerView.user || !cachedLedgerView.viewData) return null;
    return cachedLedgerView;
  } catch (error) {
    return null;
  }
}

function saveCachedLedgerView({ ledger, user, selectedStartsOn, viewData, renderedHtml = null }) {
  if (!ledger?.id || !user?.id || !viewData?.cacheable) return;
  if (viewData.financialOverview && !viewData.financialOverview.isCurrentPeriod) return;
  try {
    const cachePayload = {
      userId: user.id,
      cachedAt: Date.now(),
      ledger,
      user,
      selectedStartsOn,
      viewData,
      ...(renderedHtml && renderedHtml.length <= 900_000 ? { renderedHtml } : {}),
    };
    window.localStorage.setItem(LEDGER_VIEW_CACHE_STORAGE_KEY, JSON.stringify(cachePayload));
  } catch (error) {
    // 快取空間不足不應影響正常記帳與同步。
  }
}

function renderCachedLedgerSnapshot(cachedLedgerView) {
  if (!cachedLedgerView?.renderedHtml) return false;
  cleanupLedgerView();
  app.innerHTML = cachedLedgerView.renderedHtml;
  app.querySelector('.ledger-home')?.setAttribute('aria-busy', 'true');
  return true;
}

function clearCachedLedgerView() {
  window.localStorage.removeItem(LEDGER_VIEW_CACHE_STORAGE_KEY);
}

function ledgerViewHasActiveDraft() {
  const form = document.querySelector('#expense-form');
  if (!form) return false;
  return ledgerViewInteractionVersion !== ledgerViewSyncBaseline
    || Boolean(form.querySelector('[name="amount"]')?.value)
    || Boolean(form.querySelector('[name="itemName"]')?.value)
    || Boolean(form.querySelector('button[type="submit"]')?.disabled);
}

function readHistoryDisplayLimit() {
  const storedLimit = window.localStorage.getItem(HISTORY_DISPLAY_LIMIT_STORAGE_KEY);
  return HISTORY_DISPLAY_LIMIT_OPTIONS.includes(storedLimit) ? storedLimit : '5';
}

async function getAccessToken(session = readSession(), { forceRefresh = false } = {}) {
  if (!session) return null;

  if (!forceRefresh && session.expiresAt > Math.floor(Date.now() / 1000) + 60) {
    return session.accessToken;
  }
  if (!session.refreshToken) return forceRefresh ? null : session.accessToken;

  if (!accessTokenRefreshPromise) {
    accessTokenRefreshPromise = (async () => {
      const response = await fetch(
        `${config.supabaseUrl.replace(/\/$/, '')}/auth/v1/token?grant_type=refresh_token`,
        {
          method: 'POST',
          headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: session.refreshToken }),
        },
      );

      if (!response.ok) return null;

      const refreshedSession = await response.json();
      saveSession({
        accessToken: refreshedSession.access_token,
        refreshToken: refreshedSession.refresh_token,
        expiresAt: refreshedSession.expires_at,
      });
      return refreshedSession.access_token;
    })();
  }

  const activeRefreshPromise = accessTokenRefreshPromise;
  try {
    return await activeRefreshPromise;
  } finally {
    if (accessTokenRefreshPromise === activeRefreshPromise) accessTokenRefreshPromise = null;
  }
}

function renderSetup() {
  cleanupLedgerView();
  app.innerHTML = `
    <main class="auth-card">
      <p class="eyebrow">每日帳本</p>
      <h1>先連結你的帳本</h1>
      <p>填入 Supabase 專案網址與公開匿名金鑰後，即可使用登入連結或 Google 登入，安全建立個人帳本。</p>
      <p class="notice">這兩項設定需在部署前填入 <code>config.js</code>；不要把服務角色金鑰放入前端。</p>
    </main>`;
}

function renderLedgerResume() {
  cleanupLedgerView();
  app.innerHTML = `
    <main class="ledger-resume" aria-busy="true" aria-label="正在載入帳本">
      <div class="ledger-resume-top"><span class="ledger-resume-avatar" aria-hidden="true"></span></div>
      <section class="ledger-resume-card ledger-resume-summary" aria-hidden="true"></section>
      <section class="ledger-resume-card ledger-resume-primary" aria-hidden="true"></section>
      <section class="ledger-resume-card ledger-resume-secondary" aria-hidden="true"></section>
    </main>`;
}

function renderSignIn() {
  cleanupLedgerView();
  app.innerHTML = `
    <main class="auth-card">
      <p class="eyebrow">每日帳本</p>
      <h1>把每一筆開銷記得簡單。</h1>
      <p>登入後會自動建立你的帳本與六個預設分類。</p>
      <form class="email-sign-in" id="email-sign-in">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="name@example.com" required />
        <button class="email-button" type="submit">寄送登入連結</button>
        <p class="form-status" id="email-status" aria-live="polite"></p>
      </form>
      <div class="sign-in-divider" aria-hidden="true"><span>或</span></div>
      <button class="google-button" type="button" id="google-sign-in">使用 Google 繼續</button>
    </main>`;

  document.querySelector('#email-sign-in').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = new FormData(form).get('email').trim();
    const button = form.querySelector('button');
    const status = document.querySelector('#email-status');
    button.disabled = true;
    status.textContent = '正在寄送登入連結…';

    try {
      await sendMagicLink({
        supabaseUrl: config.supabaseUrl,
        supabaseAnonKey: config.supabaseAnonKey,
        email,
        redirectTo: window.location.href,
      });
      status.textContent = `登入連結已寄到 ${email}，請到信箱點開它。`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#google-sign-in').addEventListener('click', () => {
    startGoogleSignIn({
      supabaseUrl: config.supabaseUrl,
      redirectTo: window.location.href,
    });
  });
}

function toDateTimeLocalValue(date = new Date()) {
  const timezoneOffset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - timezoneOffset).toISOString().slice(0, 16);
}

function taiwanDateISO(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function formatAmount(amount) {
  return new Intl.NumberFormat('zh-TW').format(amount);
}

function formatEntryAmount(entry) {
  return `${entry?.is_reimbursement ? '+' : ''}$${formatAmount(Number(entry?.amount || 0))}`;
}

function formatEntryPaymentMethod(entry) {
  const paymentMethod = entry?.payment_method === 'cash' ? '現金' : '信用卡';
  return entry?.is_reimbursement ? `收回款・${paymentMethod}` : paymentMethod;
}

function showExpenseSavedToast({ itemName, amount, isReimbursement = false }) {
  document.querySelector('.expense-saved-toast')?.remove();
  const toast = document.createElement('aside');
  toast.className = 'expense-saved-toast';
  const message = document.createElement('span');
  message.textContent = `${isReimbursement ? '已記錄收回款' : '已記錄'} ${formatEntryAmount({ amount, is_reimbursement: isReimbursement })}・${itemName}`;
  toast.append(message);
  document.body.append(toast);
  toast.dismissTimer = window.setTimeout(() => toast.remove(), 3200);
}

function formatEntryTime(value) {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatEntryDate(value) {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).format(new Date(value));
}

function formatPeriodDate(value) {
  const parts = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  const dateParts = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${dateParts.year}/${dateParts.month}/${dateParts.day}`;
}

function formatAnalysisPercent(value, maximumFractionDigits = 0) {
  return `${new Intl.NumberFormat('zh-TW', { maximumFractionDigits }).format(value || 0)}%`;
}

function renderExpenseAnalysis({
  analysis,
  annualForecast,
  annualForecastSupported,
  periodMonthLabel,
  periodLabel,
  canGoNext,
  chartColors,
  savingsAmount,
  savingsRate,
  savingsBreakdown,
}) {
  const maximumWeekdayAverage = Math.max(
    1,
    ...analysis.weekdayDistribution.map((weekday) => weekday.average),
  );
  const weekdayRows = analysis.weekdayDistribution.map((weekday) => `
    <li>
      <span>${escapeHtml(weekday.shortLabel)}</span>
      <span class="analysis-bar-track"><span style="width:${Math.max(2, (weekday.average / maximumWeekdayAverage) * 100)}%"></span></span>
      <strong>$${formatAmount(weekday.average)}</strong>
      <small>${weekday.occurrences} 週平均</small>
    </li>`).join('');
  const countryCards = analysis.countryComparisons.map((country, index) => `
    <li style="--country-accent:${chartColors[(index + 3) % chartColors.length]}">
      <span>${escapeHtml(country.name)}</span>
      <strong>${formatAnalysisPercent(country.ratio)}</strong>
      <small>我的比例</small>
      <em>${escapeHtml(country.sourceLabel)}・NT$${formatAmount(country.amount)}</em>
    </li>`).join('');
  const merchantBlock = (title, summary, emptyMessage) => `
    <section class="merchant-analysis-block">
      <div class="analysis-subheading">
        <div><p>${escapeHtml(title)}</p><strong>$${formatAmount(summary.total)}</strong></div>
        <div><span>${summary.count} 次</span><small>平均 $${formatAmount(summary.average)}</small></div>
      </div>
      <p class="analysis-share">占日常開銷 ${formatAnalysisPercent(summary.share, 1)}</p>
      <ul>${summary.items.map((item) => `
        <li><span>${escapeHtml(item.name)}<small>${item.count} 次・平均 $${formatAmount(item.average)}</small></span><strong>$${formatAmount(item.amount)}</strong></li>`).join('') || `<li class="analysis-empty">${escapeHtml(emptyMessage)}</li>`}</ul>
    </section>`;
  const nature = analysis.spendingNature;
  const natureTotal = Math.max(1, nature.maintenance.amount + nature.pleasure.amount);
  const pleasureItems = nature.pleasure.items.slice(0, 6).map((item) => `
    <li><span>${escapeHtml(item.name)}<small>${item.count} 筆</small></span><strong>$${formatAmount(item.amount)}</strong></li>`).join('');
  const comparisonValue = (row) => {
    if (row.status === 'new') return '新增';
    if (row.status === 'none') return '本期無開銷';
    if (row.status === 'same') return '0%';
    const arrow = row.status === 'up' ? '↑' : '↓';
    return `${arrow} ${formatAnalysisPercent(Math.abs(row.percentChange), 1)}`;
  };
  const comparisonRows = analysis.comparison.rows.map((row) => `
    <tr>
      <th scope="row">${escapeHtml(row.label)}</th>
      <td>$${formatAmount(row.currentAmount)}</td>
      <td>$${formatAmount(row.previousAmount)}</td>
      <td class="comparison-${row.status}">${escapeHtml(comparisonValue(row))}</td>
    </tr>`).join('');
  const analysisSavingsAmount = Number.isFinite(savingsAmount) ? savingsAmount : null;
  const analysisSavingsRate = Number.isFinite(savingsRate) ? savingsRate : null;
  const analysisSavingsRateLabel = analysisSavingsRate === null
    ? '儲蓄率 —'
    : `儲蓄率 ${analysisSavingsRate.toFixed(1)}%`;
  const analysisSavingsRateClass = analysisSavingsRate !== null && analysisSavingsRate < 0
    ? 'analysis-rate-negative'
    : 'analysis-rate-positive';
  const savingsBreakdownMarkup = savingsBreakdown
    ? `<div class="analysis-savings-breakdown" aria-label="本期可存額計算">
        <div><span>本月總收入</span><strong>NT$ ${formatAmount(savingsBreakdown.totalIncome)}</strong></div>
        <div><span>− 現金開銷</span><strong>NT$ ${formatAmount(savingsBreakdown.cashExpense)}</strong></div>
        <div><span>− 固定開銷（現金）</span><strong>NT$ ${formatAmount(savingsBreakdown.cashFixedExpense)}</strong></div>
        <div><span>− 信用卡帳單（不含投資）</span><strong>NT$ ${formatAmount(savingsBreakdown.livingCardBill)}</strong></div>
        ${savingsBreakdown.cashInvestment ? `<div><span>投資使現金${savingsBreakdown.cashInvestment > 0 ? '減少' : '增加'}（另列）</span><strong>NT$ ${formatAmount(Math.abs(savingsBreakdown.cashInvestment))}</strong></div>` : ''}
        ${savingsBreakdown.cardInvestment ? `<div><span>帳單中的投資（另列）</span><strong>NT$ ${formatAmount(savingsBreakdown.cardInvestment)}</strong></div>` : ''}
        <div><span>本期現金淨變動</span><strong>NT$ ${formatAmount(savingsBreakdown.cashFlowAmount)}</strong></div>
      </div>`
    : '';
  const annualDisplay = annualForecastDisplayValues(annualForecast);
  const annualSavingsRate = annualDisplay.averageSavingsRate;
  const annualSavingsRateLabel = Number.isFinite(annualSavingsRate)
    ? `平均儲蓄率 ${formatAnalysisPercent(annualSavingsRate, 1)}`
    : '平均儲蓄率 —';
  const annualSavingsRateClass = annualSavingsRate !== null && annualSavingsRate < 0
    ? 'analysis-rate-negative'
    : 'analysis-rate-positive';
  const annualForecastBasis = annualForecast.inputs.includesCurrentPeriod
    ? '本期目前已記錄的日常開銷'
    : `近 ${annualForecast.inputs.recentPeriodCount || 1} 期平均日常開銷`;
  const annualSalaryBasis = annualForecast.inputs.salaryPeriodCount
    ? `年度週期內 ${annualForecast.inputs.salaryPeriodCount} 期已輸入薪資平均`
    : '目前月薪（尚無年度薪資紀錄）';

  return `
    <section class="analysis-page" id="expense-analysis-page" aria-label="${escapeHtml(periodMonthLabel)}消費分析">
      <header class="analysis-page-header">
        <button class="analysis-back" type="button" data-action="close-analysis" aria-label="返回本期總覽">‹</button>
        <div><p class="eyebrow">生活消費誌</p><h1>${escapeHtml(periodMonthLabel)}分析</h1></div>
        <div class="analysis-period-switcher" aria-label="切換分析週期">
          <button type="button" data-analysis-period-direction="previous" aria-label="查看上一期分析">‹</button>
          <span><strong>${escapeHtml(periodMonthLabel)}</strong><small>${escapeHtml(periodLabel)}</small></span>
          <button type="button" data-analysis-period-direction="next" aria-label="查看下一期分析" ${canGoNext ? '' : 'disabled'}>›</button>
        </div>
      </header>

      <section class="analysis-section analysis-totals-section">
        <div class="analysis-section-heading"><p class="eyebrow">生活全貌</p><h2>本期生活成本</h2></div>
        <div class="analysis-total-grid">
          <article class="analysis-total-primary"><span>完整生活開銷（不包含代墊）</span><strong>NT$ ${formatAmount(analysis.totals.completeLivingSpend)}</strong><small>非固定開銷＋本期全部固定開銷</small></article>
          <article><span>日常開銷每日平均</span><strong>NT$ ${formatAmount(analysis.totals.dailyAverage)}</strong><small>非固定開銷・${analysis.period.elapsedDays} 天</small></article>
          <article><span>完整生活成本每日平均</span><strong>NT$ ${formatAmount(analysis.totals.completeDailyAverage)}</strong><small>包含固定成本</small></article>
          <article class="analysis-total-savings"><span>本期可存額</span><strong>NT$ ${analysisSavingsAmount === null ? '—' : formatAmount(analysisSavingsAmount)}</strong>${savingsBreakdownMarkup}<small class="${analysisSavingsRateClass}">${analysisSavingsRateLabel}</small></article>
        </div>
      </section>

      <section class="analysis-section analysis-weekday-section">
        <div class="analysis-section-heading"><p class="eyebrow">日常節奏</p><h2>星期消費分布</h2><span>不含固定開銷</span></div>
        <ul class="weekday-analysis">${weekdayRows}</ul>
      </section>

      <section class="analysis-section analysis-country-section">
        <div class="analysis-section-heading"><p class="eyebrow">生活尺度</p><h2>各國生活費比較</h2><span>單身租房族每月平均</span></div>
        <p class="country-spending-level">你的消費水平為 <strong>${escapeHtml(analysis.spendingLevel)}</strong></p>
        <p class="country-projection">本期完整生活開銷 <strong>NT$ ${formatAmount(analysis.totals.completeLivingSpend)}</strong></p>
        <ul class="country-analysis-grid">${countryCards}</ul>
      </section>

      <section class="analysis-section analysis-merchants-section">
        <div class="analysis-section-heading"><p class="eyebrow">生活習慣</p><h2>速食與超商</h2><span>固定開銷不納入</span></div>
        <div class="merchant-analysis-grid">
          ${merchantBlock('速食店', analysis.merchantAnalysis.fastFood, '本期沒有速食店開銷')}
          ${merchantBlock('便利商店', analysis.merchantAnalysis.convenience, '本期沒有便利商店開銷')}
        </div>
      </section>

      <section class="analysis-section analysis-nature-section">
        <div class="analysis-section-heading"><p class="eyebrow">消費心情</p><h2>維持生活與快樂支出</h2><span>依分類設定・不含固定開銷</span></div>
        <div class="nature-analysis-grid">
          <div class="nature-balance" role="img" aria-label="維持生活 ${formatAnalysisPercent(nature.maintenance.share)}，快樂支出 ${formatAnalysisPercent(nature.pleasure.share)}">
            <span class="nature-maintenance" style="width:${(nature.maintenance.amount / natureTotal) * 100}%"></span>
            <span class="nature-pleasure" style="width:${(nature.pleasure.amount / natureTotal) * 100}%"></span>
          </div>
          <article><span>維持生活</span><strong>$${formatAmount(nature.maintenance.amount)}</strong><small>${formatAnalysisPercent(nature.maintenance.share)}</small></article>
          <article><span>快樂支出</span><strong>$${formatAmount(nature.pleasure.amount)}</strong><small>${formatAnalysisPercent(nature.pleasure.share)}</small></article>
          <ul class="pleasure-item-list">${pleasureItems || '<li class="analysis-empty">本期尚無快樂支出</li>'}</ul>
        </div>
      </section>

      <section class="analysis-section analysis-comparison-section">
        <div class="analysis-section-heading"><p class="eyebrow">前後變化</p><h2>${escapeHtml(analysis.comparison.label)}</h2><span>同期 ${analysis.comparison.elapsedDays} 天・不含固定開銷</span></div>
        <blockquote>${escapeHtml(analysis.comparison.summary)}</blockquote>
        <p class="previous-full-total">完整上期總額 <strong>NT$ ${formatAmount(analysis.comparison.previousFullTotal)}</strong></p>
        <div class="analysis-table-scroll"><table class="comparison-table"><thead><tr><th>項目</th><th>本期同期</th><th>上期同期</th><th>變化</th></tr></thead><tbody>${comparisonRows}</tbody></table></div>
      </section>

      <section class="analysis-section annual-overview-section">
        <div class="analysis-section-heading"><p class="eyebrow">年度預估</p><h2>年度總覽</h2><span>${escapeHtml(annualForecast.cycle.label)}・${annualForecast.cycle.startsOn.replaceAll('-', '/')}－${annualForecast.cycle.endsOn.replaceAll('-', '/')}</span></div>
        <p class="annual-overview-note">依${annualSalaryBasis}、固定開銷與${annualForecastBasis}推估。</p>
        <div class="annual-overview-grid">
          <article><span>年度收入</span><strong>NT$ ${formatAmount(annualDisplay.annualIncome)}</strong><small>每月平均收入 NT$ ${formatAmount(Math.round(annualDisplay.salaryAnnualIncome / 12))} × 12 ＋ 分紅、年終 NT$ ${formatAmount(annualDisplay.supplementalIncome)}</small></article>
          <article><span>年度生活開銷</span><strong>NT$ ${formatAmount(annualDisplay.annualLivingExpense)}</strong><small>月平均 NT$ ${formatAmount(annualForecast.averageMonthlyLivingExpense)}・近幾期平均日常開銷 × 12</small></article>
          <article><span>年度固定開銷</span><strong>NT$ ${formatAmount(annualDisplay.annualFixedExpense)}</strong><small>月平均 NT$ ${formatAmount(Math.round(annualDisplay.annualFixedExpense / 12))}・每月固定開銷 × 12 ＋ 年繳</small></article>
          <article class="annual-overview-savings"><span>預估全年可存</span><strong>NT$ ${formatAmount(annualDisplay.estimatedAnnualSavings)}</strong><small>收入 NT$ ${formatAmount(annualDisplay.annualIncome)} − 生活 NT$ ${formatAmount(annualDisplay.annualLivingExpense)} − 固定 NT$ ${formatAmount(annualDisplay.annualFixedExpense)}</small><small>平均每月可存 NT$ ${formatAmount(annualDisplay.averageMonthlySavings)}</small><small class="${annualSavingsRateClass}">${annualSavingsRateLabel}</small></article>
        </div>
        <div class="annual-forecast-detail">
          <p><span>平均每月可存</span><strong>NT$ ${formatAmount(annualDisplay.averageMonthlySavings)}</strong></p>
          <p><span>預估年終＋分紅</span><strong>NT$ ${formatAmount(annualDisplay.supplementalIncome)}</strong></p>
        </div>
      </section>
    </section>`;
}

function currentAccountingPeriod(now = new Date(), startDay = 5) {
  let start = new Date(now.getFullYear(), now.getMonth(), startDay);
  if (now < start) {
    start = new Date(now.getFullYear(), now.getMonth() - 1, startDay);
  }
  const end = new Date(start.getFullYear(), start.getMonth() + 1, startDay);
  return { start, end };
}

function localDateFromISO(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

async function loadLedgerViewData(ledger, expenseAdapter, selectedStartsOn = null) {
  let entriesLoaded = false;
  const entriesPromise = expenseAdapter.listExpenseEntries(ledger.id)
    .then((entries) => {
      entriesLoaded = true;
      return entries;
    })
    .catch(() => []);

  let financialOverview = null;
  let financialOverviewLoaded = false;
  try {
    const [currentPeriod, settings, fixedExpenseRules, salaryPeriods] = await Promise.all([
      expenseAdapter.ensureCurrentAccountingPeriod(ledger.id),
      expenseAdapter.getFinancialSettings(ledger.id),
      expenseAdapter.listFixedExpenseRules(ledger.id),
      expenseAdapter.listAccountingPeriods({ ledgerId: ledger.id }).catch(() => []),
    ]);
    const selectedDay = selectedStartsOn ? Number(String(selectedStartsOn).slice(-2)) : null;
    const selectedPeriodIsStaleCurrent = Boolean(
      selectedStartsOn
      && selectedStartsOn !== currentPeriod.starts_on
      && selectedDay !== settings.cycle_start_day
      && selectedStartsOn >= currentPeriod.starts_on
      && selectedStartsOn <= currentPeriod.ends_on,
    );
    const targetStartsOn = selectedPeriodIsStaleCurrent
      ? currentPeriod.starts_on
      : (selectedStartsOn ?? currentPeriod.starts_on);
    const isCurrentPeriod = targetStartsOn === currentPeriod.starts_on;
    const isFuturePeriod = targetStartsOn > currentPeriod.starts_on;
    const storedPeriod = isCurrentPeriod
      ? currentPeriod
      : await expenseAdapter.getAccountingPeriod({ ledgerId: ledger.id, startsOn: targetStartsOn });
    const targetBounds = accountingPeriodFromStart(targetStartsOn);
    const fallbackPreviousStartsOn = shiftAccountingPeriodStart(targetStartsOn, -1);
    const previousStoredPeriod = await expenseAdapter.getPreviousAccountingPeriod({
      ledgerId: ledger.id,
      startsOn: targetStartsOn,
    }).catch(() => null);
    const inheritedLivingExpenseLimit = previousStoredPeriod?.living_expense_limit_amount ?? null;
    const period = storedPeriod ?? {
      ledger_id: ledger.id,
      starts_on: targetBounds.startsOn,
      ends_on: targetBounds.endsOn,
      // 未來週期先沿用上一期作為預設，儲存或修改時才建立該期資料。
      salary_amount: isFuturePeriod
        ? (previousStoredPeriod?.salary_amount ?? settings?.default_salary_amount ?? 0)
        : 0,
      previous_card_bill_amount: isFuturePeriod
        ? (previousStoredPeriod?.previous_card_bill_amount ?? null)
        : null,
      previous_card_investment_amount: isFuturePeriod
        ? (previousStoredPeriod?.previous_card_investment_amount ?? 0)
        : 0,
      previous_card_bill_zero_confirmed: isFuturePeriod
        ? Boolean(previousStoredPeriod?.previous_card_bill_zero_confirmed)
        : false,
      living_expense_limit_amount: inheritedLivingExpenseLimit,
    };
    if (storedPeriod && (isCurrentPeriod || isFuturePeriod) && storedPeriod.living_expense_limit_amount == null) {
      period.living_expense_limit_amount = inheritedLivingExpenseLimit;
    }
    const previousBounds = accountingPeriodFromStart(fallbackPreviousStartsOn);
    const previousPeriod = previousStoredPeriod ?? {
      starts_on: previousBounds.startsOn,
      ends_on: previousBounds.endsOn,
    };
    const [otherIncomeEntries, analysisEntries, merchantGroups, expenseAdvances, fixedExpenseOverrides] = await Promise.all([
      expenseAdapter.listOtherIncomeEntries({
        ledgerId: ledger.id,
        startsOn: period.starts_on,
        endsOn: period.ends_on,
      }),
      expenseAdapter.listExpenseEntriesForRange({
        ledgerId: ledger.id,
        startsOn: previousPeriod.starts_on,
        endsOn: period.ends_on,
      }),
      expenseAdapter.listMerchantGroups(ledger.id),
      expenseAdapter.listExpenseAdvances(ledger.id),
      expenseAdapter.listFixedExpensePeriodOverrides({
        ledgerId: ledger.id,
        accountingPeriodStart: period.starts_on,
      }),
    ]);
    const fixedExpenseOverrideByRuleId = new Map(
      fixedExpenseOverrides.map((override) => [override.fixed_expense_rule_id, override.amount]),
    );
    const effectiveFixedExpenseRules = fixedExpenseRules.map((rule) => ({
      ...rule,
      base_amount: rule.amount,
      amount: fixedExpenseOverrideByRuleId.get(rule.id) ?? rule.amount,
    }));
    financialOverview = {
      period,
      previousPeriod,
      salaryPeriods,
      settings,
      otherIncomeEntries,
      fixedExpenseRules: effectiveFixedExpenseRules,
      fixedExpenseSchedulingSupported: expenseAdapter.fixedExpenseSchedulingSupported === true,
      cardInvestmentSupported: Object.hasOwn(currentPeriod, 'previous_card_investment_amount'),
      expenseAdvances,
      expenseAdvancesSupported: expenseAdapter.expenseAdvancesSupported === true,
      currentStartsOn: currentPeriod.starts_on,
      isCurrentPeriod,
      isFuturePeriod,
      hasStoredPeriod: Boolean(storedPeriod),
    };
    financialOverview.analysisSettingsSupported = expenseAdapter.expenseAnalysisSettingsSupported === true;
    financialOverview.merchantGroups = merchantGroups;
    financialOverview.analysisEntries = analysisEntries;
    financialOverviewLoaded = true;
  } catch (error) {
    financialOverview = null;
  }

  const entries = await entriesPromise;
  return {
    financialOverview,
    entries,
    analysisEntries: financialOverview?.analysisEntries ?? entries,
    merchantGroups: financialOverview?.merchantGroups ?? [],
    analysisSettingsSupported: financialOverview?.analysisSettingsSupported ?? false,
    cacheable: financialOverviewLoaded || entriesLoaded,
  };
}

async function enterTravelMode(ledger, user, expenseAdapter, tripId) {
  cleanupLedgerView();
  cleanupLedgerView = () => {};
  window.localStorage.setItem(ACTIVE_TRAVEL_STORAGE_KEY, JSON.stringify({ ledgerId: ledger.id, tripId }));
  setTravelBrowserTheme(true);
  try {
    await renderTravelTrip({
      app, ledger, user, adapter: expenseAdapter, tripId,
      onEnter: (nextTripId) => enterTravelMode(ledger, user, expenseAdapter, nextTripId),
      onExit: async () => {
        window.localStorage.removeItem(ACTIVE_TRAVEL_STORAGE_KEY);
        setTravelBrowserTheme(false);
        setModalBackgroundLocked(false, { force: true });
        await renderLedger(ledger, user, expenseAdapter);
      },
      onModalChange: setModalBackgroundLocked,
    });
  } catch (error) {
    window.localStorage.removeItem(ACTIVE_TRAVEL_STORAGE_KEY);
    setTravelBrowserTheme(false);
    setModalBackgroundLocked(false, { force: true });
    await renderLedger(ledger, user, expenseAdapter);
    const status = document.querySelector('#expense-status');
    if (status) status.textContent = error.message || '無法開啟旅遊帳本。';
  }
}

async function renderLedger(
  ledger,
  user,
  expenseAdapter,
  selectedStartsOn = null,
  { viewData = null, persistViewData = true } = {},
) {
  const renderGeneration = ++ledgerRenderGeneration;
  const hasProvidedViewData = Boolean(viewData);
  const existingLedgerView = app.querySelector('.ledger-home')?.dataset.mobileView;
  const existingSettingsDialog = app.querySelector('#ledger-settings-dialog');
  const shouldReopenSettingsDialog = existingSettingsDialog?.open === true;
  const existingSettingsSection = existingSettingsDialog?.querySelector('details[open]')?.dataset.settingsSection || '';
  const existingExpenseSearchKeyword = app.querySelector('#expense-search-input')?.value.trim() || '';
  const preferredMobileView = ['finance', 'analysis', 'search'].includes(existingLedgerView)
    ? existingLedgerView
    : 'main';
  const resolvedViewData = viewData
    ?? await loadLedgerViewData(ledger, expenseAdapter, selectedStartsOn);
  if (renderGeneration !== ledgerRenderGeneration) return false;
  if (!hasProvidedViewData && ledgerViewHasUnsavedExpenseDraft()) return false;
  const {
    financialOverview,
    entries,
    analysisEntries = entries,
    merchantGroups = [],
    analysisSettingsSupported = false,
  } = resolvedViewData;
  activeLedgerViewData = resolvedViewData;
  if (persistViewData) {
    saveCachedLedgerView({
      ledger,
      user,
      selectedStartsOn: financialOverview?.period?.starts_on ?? selectedStartsOn,
      viewData: resolvedViewData,
    });
  }

  const categoryNames = new Map(ledger.categories.map((category) => [category.id, category.name]));
  const userEmail = user.email || '目前使用者';
  const userDisplayName = user.user_metadata?.full_name || userEmail.split('@')[0];
  const userInitial = Array.from(userDisplayName.trim())[0]?.toUpperCase() || '我';
  const fallbackPeriod = currentAccountingPeriod();
  const periodStart = financialOverview
    ? localDateFromISO(financialOverview.period.starts_on)
    : fallbackPeriod.start;
  const periodEnd = financialOverview
    ? new Date(localDateFromISO(financialOverview.period.ends_on).getTime() + 86_400_000)
    : fallbackPeriod.end;
  const periodEntries = analysisEntries.filter((entry) => {
    const occurredAt = new Date(entry.occurred_at);
    return occurredAt >= periodStart && occurredAt < periodEnd;
  });
  const investmentCategoryIds = new Set(
    ledger.categories.filter((category) => category.name.trim() === '投資').map((category) => category.id),
  );
  const isInvestment = (entry) => investmentCategoryIds.has(entry.category_id);
  const expenseAdvances = decorateExpenseAdvances(financialOverview?.expenseAdvances ?? []);
  const personalAnalysisEntries = applyPersonalExpenseAmounts(analysisEntries, expenseAdvances);
  const analysisPersonalEntries = applyAnalysisExpenseAmounts(analysisEntries, expenseAdvances);
  const annualAnalysisEntries = applyAnalysisExpenseAmounts(entries, expenseAdvances);
  const personalPeriodEntries = personalAnalysisEntries.filter((entry) => {
    const occurredAt = new Date(entry.occurred_at);
    return occurredAt >= periodStart && occurredAt < periodEnd;
  });
  const analysisPeriodEntries = analysisPersonalEntries.filter((entry) => {
    const occurredAt = new Date(entry.occurred_at);
    return occurredAt >= periodStart && occurredAt < periodEnd;
  });
  const periodAdvanceRepayments = financialOverview
    ? advanceRepaymentsInPeriod(
      expenseAdvances,
      financialOverview.period.starts_on,
      financialOverview.period.ends_on,
    )
    : [];
  const advancesByRepaymentId = new Map(expenseAdvances.flatMap((advance) =>
    (advance.repayments ?? []).map((repayment) => [repayment.id, advance])));
  const expenseCategoryById = new Map(entries.map((entry) => [entry.id, entry.category_id]));
  const investmentAdvanceRepayments = periodAdvanceRepayments.filter((repayment) => {
    const advance = advancesByRepaymentId.get(repayment.id);
    const categoryId = advance?.expense?.category_id ?? expenseCategoryById.get(advance?.expenseEntryId);
    return investmentCategoryIds.has(categoryId);
  });
  const investmentRepaymentIds = new Set(investmentAdvanceRepayments.map((repayment) => repayment.id));
  const isCurrentPeriod = financialOverview?.isCurrentPeriod ?? true;
  const isFuturePeriod = financialOverview?.isFuturePeriod ?? false;
  const isHistoricalPeriod = Boolean(financialOverview && !isCurrentPeriod && !isFuturePeriod);
  const canEditPeriodFinance = Boolean(financialOverview);
  const fixedExpensesForSummary = !isHistoricalPeriod
    ? (financialOverview?.fixedExpenseRules ?? []).filter((rule) => scheduledDateInAccountingPeriod(
      financialOverview.period.starts_on,
      financialOverview.period.ends_on,
      rule.scheduled_day,
      rule.recurrence_type === 'yearly' ? rule.scheduled_month : null,
    ))
    : periodEntries.filter((entry) => entry.is_fixed);
  const calculatedSummary = financialOverview ? calculateFinancialSummary({
    periodEntries,
    investmentCategoryIds,
    fixedExpenseRules: fixedExpensesForSummary,
    salaryAmount: financialOverview.period.salary_amount,
    otherIncomeEntries: financialOverview.otherIncomeEntries,
    advanceRepaymentEntries: periodAdvanceRepayments,
    investmentAdvanceRepaymentEntries: investmentAdvanceRepayments,
    previousCardBillAmount: financialOverview.period.previous_card_bill_amount,
    previousCardInvestmentAmount: financialOverview.period.previous_card_investment_amount ?? 0,
    previousCardBillZeroConfirmed: financialOverview.period.previous_card_bill_zero_confirmed,
  }) : null;
  const cashTotal = calculatedSummary?.cashTotal ?? periodEntries
    .filter((entry) => !entry.is_fixed && !isInvestment(entry) && entry.payment_method === 'cash')
    .reduce((total, entry) => total + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0);
  const creditCardTotal = calculatedSummary?.creditCardTotal ?? periodEntries
    .filter((entry) => !entry.is_fixed && !isInvestment(entry) && entry.payment_method === 'credit_card')
    .reduce((total, entry) => total + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0);
  const investmentEntriesForSummary = periodEntries
    .filter((entry) => !entry.is_fixed && isInvestment(entry))
    .sort((left, right) => new Date(right.occurred_at) - new Date(left.occurred_at));
  const fixedInvestmentsForSummary = fixedExpensesForSummary.filter(isInvestment);
  const investmentTotal = calculatedSummary?.investmentTotal ?? investmentEntriesForSummary
    .reduce((total, entry) => total + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0)
    + fixedInvestmentsForSummary.reduce((total, rule) => total + Number(rule.amount || 0), 0)
    - investmentAdvanceRepayments.reduce((total, repayment) => total + Number(repayment.amount || 0), 0);
  const cashInvestmentTotal = calculatedSummary?.cashInvestmentTotal ?? investmentEntriesForSummary
    .filter((entry) => entry.payment_method === 'cash')
    .reduce((total, entry) => total + (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0), 0)
    + fixedInvestmentsForSummary
      .filter((rule) => rule.payment_method === 'cash')
      .reduce((total, rule) => total + Number(rule.amount || 0), 0)
    - investmentAdvanceRepayments.reduce((total, repayment) => total + Number(repayment.amount || 0), 0);
  const cardInvestmentAmount = financialOverview?.period.previous_card_investment_amount ?? 0;
  const investmentCashOutflowTotal = calculatedSummary?.investmentCashOutflowTotal
    ?? cashInvestmentTotal + cardInvestmentAmount;
  const investmentCashEffect = investmentCashOutflowTotal > 0
    ? `現金減少 $${formatAmount(investmentCashOutflowTotal)}`
    : investmentCashOutflowTotal < 0
      ? `現金增加 $${formatAmount(Math.abs(investmentCashOutflowTotal))}`
      : '現金未變動';
  const cashEntriesForSummary = periodEntries
    .filter((entry) => !entry.is_fixed && !isInvestment(entry) && entry.payment_method === 'cash');
  const creditCardEntriesForSummary = periodEntries
    .filter((entry) => !entry.is_fixed && !isInvestment(entry) && entry.payment_method === 'credit_card')
    .sort((left, right) => new Date(right.occurred_at) - new Date(left.occurred_at));
  const cashSummaryItems = [
    ...cashEntriesForSummary.map((entry) => ({
      name: entry.is_reimbursement ? `${entry.item_name}（收回款）` : entry.item_name,
      amount: (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0),
      occurredAt: entry.occurred_at,
    })),
    ...periodAdvanceRepayments.filter((repayment) => !investmentRepaymentIds.has(repayment.id)).map((repayment) => ({
      name: `代墊收回・${advancesByRepaymentId.get(repayment.id)?.debtorName || '未指定對象'}`,
      amount: -Number(repayment.amount || 0),
      occurredAt: repayment.receivedAt,
    })),
  ].sort((left, right) => new Date(right.occurredAt) - new Date(left.occurredAt));
  const creditCardSummaryItems = creditCardEntriesForSummary.map((entry) => ({
    name: entry.item_name,
    amount: (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0),
  }));
  const investmentSummaryItems = [
    ...investmentEntriesForSummary.map((entry) => ({
      name: `${entry.item_name}・${formatEntryPaymentMethod(entry)}`,
      amount: (entry.is_reimbursement ? -1 : 1) * Number(entry.amount || 0),
      occurredAt: entry.occurred_at,
    })),
    ...fixedInvestmentsForSummary.map((rule) => ({
      name: `${rule.item_name}・固定・${formatEntryPaymentMethod(rule)}`,
      amount: Number(rule.amount || 0),
      occurredAt: rule.occurred_at ?? financialOverview?.period.starts_on,
    })),
    ...investmentAdvanceRepayments.map((repayment) => ({
      name: `代墊收回・${advancesByRepaymentId.get(repayment.id)?.debtorName || '未指定對象'}`,
      amount: -Number(repayment.amount || 0),
      occurredAt: repayment.receivedAt,
    })),
  ].sort((left, right) => new Date(right.occurredAt) - new Date(left.occurredAt));
  const advanceRepaymentTotal = calculatedSummary?.advanceRepaymentTotal ?? 0;
  const netCashOutflowTotal = calculatedSummary?.netCashOutflowTotal ?? cashTotal;
  const cashSummaryDisplayAmount = `${netCashOutflowTotal < 0 ? '+' : ''}$${formatAmount(Math.abs(netCashOutflowTotal))}`;
  const personalNonFixedExpenseTotal = livingExpenseSpentTotal(
    personalPeriodEntries,
    investmentCategoryIds,
  );
  const generatedExpenseTotal = calculatedSummary?.generatedExpenseTotal
    ?? periodEntries.reduce((total, entry) => total + entry.amount, 0);
  const personalGeneratedExpenseTotal = personalPeriodEntries
    .reduce((total, entry) => total + entry.amount, 0);
  const fixedExpenseTotal = calculatedSummary?.fixedExpenseTotal ?? null;
  const dailyLivingBudget = calculateDailyLivingBudget({
    livingExpenseLimitAmount: financialOverview?.period.living_expense_limit_amount,
    spentAmount: personalNonFixedExpenseTotal,
    periodStart: financialOverview?.period.starts_on,
    periodEnd: financialOverview?.period.ends_on,
    now: new Date(),
  });
  const dailyLivingBudgetMarkup = dailyLivingBudget
    ? `<section class="daily-living-budget-panel" aria-label="本期生活開銷預算"><aside class="daily-living-budget${dailyLivingBudget.remainingAmount < 0 ? ' is-over-budget' : ''}">
        <div><span>每日還可花</span><strong>${dailyLivingBudget.remainingDays > 0
    ? `${dailyLivingBudget.remainingAmount < 0 ? '−' : ''}$${formatAmount(Math.abs(dailyLivingBudget.dailyAmount))}`
    : '—'}</strong></div>
        <small>上限 $${formatAmount(dailyLivingBudget.limit)}（不含固定開銷）・已花 $${formatAmount(dailyLivingBudget.spent)}${dailyLivingBudget.remainingDays > 0 ? `・剩 ${dailyLivingBudget.remainingDays} 天` : '・本期已結束'}</small>
      </aside></section>`
    : '';
  // 圓餅圖與消費分析只呈現本人實際負擔；全額代墊會排除，部分代墊只保留自己的部分。
  const analysisExpenseTotal = analysisPeriodEntries
    .reduce((total, entry) => total + entry.amount, 0);
  const fixedCreditCardExpenseTotal = fixedExpensesForSummary
    .filter((entry) => entry.payment_method === 'credit_card')
    .reduce((total, entry) => total + Number(entry.amount || 0), 0);
  const totalIncome = calculatedSummary?.totalIncome ?? null;
  const savingsAmount = calculatedSummary?.savingsAmount ?? null;
  const savingsRate = Number.isFinite(totalIncome) && totalIncome > 0 && Number.isFinite(savingsAmount)
    ? (savingsAmount / totalIncome) * 100
    : null;
  const savingsRateLabel = savingsRate === null ? '' : `儲蓄率 ${savingsRate.toFixed(1)}%`;
  const savingsRateClass = savingsRate !== null && savingsRate < 0 ? ' savings-rate-negative' : '';
  const annualRecentSpending = financialOverview
    ? recentVariableSpending({
      entries: annualAnalysisEntries,
      cycleStartDay: financialOverview.settings.cycle_start_day,
      now: new Date(),
      limit: 3,
    })
    : { periods: [], includesCurrentPeriod: false };
  const annualForecast = buildAnnualFinancialForecast({
    now: new Date(),
    annualCycleStartMonth: financialOverview?.settings.annual_cycle_start_month ?? 1,
    currentSalaryAmount: financialOverview?.period.salary_amount
      ?? financialOverview?.settings.default_salary_amount
      ?? 0,
    salaryPeriods: financialOverview?.salaryPeriods ?? [],
    fixedExpenseRules: financialOverview?.fixedExpenseRules ?? [],
    recentVariableSpendAmounts: annualRecentSpending.periods.map((period) => period.amount),
    includesCurrentPeriod: annualRecentSpending.includesCurrentPeriod,
    expectedBonusAmount: financialOverview?.settings.annual_expected_bonus_amount ?? 0,
    expectedDividendAmount: financialOverview?.settings.annual_expected_dividend_amount ?? 0,
  });
  const activeStartsOn = financialOverview?.period.starts_on;
  const previousStartsOn = activeStartsOn
    ? shiftAccountingPeriodStart(activeStartsOn, -1)
    : null;
  const nextStartsOn = activeStartsOn
    ? shiftAccountingPeriodStart(activeStartsOn, 1)
    : null;
  const previousPeriodForAnalysis = financialOverview?.previousPeriod
    ? {
      startsOn: financialOverview.previousPeriod.starts_on,
      endsOn: financialOverview.previousPeriod.ends_on,
    }
    : previousStartsOn
      ? accountingPeriodFromStart(previousStartsOn)
      : null;
  const previousPeriodStart = previousPeriodForAnalysis?.startsOn
    ? localDateFromISO(previousPeriodForAnalysis.startsOn)
    : periodStart;
  const previousPeriodEnd = previousPeriodForAnalysis?.endsOn
    ? new Date(localDateFromISO(previousPeriodForAnalysis.endsOn).getTime() + 86_400_000)
    : periodStart;
  const previousEntries = personalAnalysisEntries.filter((entry) => {
    const occurredAt = new Date(entry.occurred_at);
    return occurredAt >= previousPeriodStart && occurredAt < previousPeriodEnd;
  });
  const previousAnalysisEntries = analysisPersonalEntries.filter((entry) => {
    const occurredAt = new Date(entry.occurred_at);
    return occurredAt >= previousPeriodStart && occurredAt < previousPeriodEnd;
  });
  const previousExpenseTotal = previousEntries.reduce((total, entry) => total + entry.amount, 0);
  const periodComparison = compareExpenseTotals(personalGeneratedExpenseTotal, previousExpenseTotal);
  const comparisonPercent = periodComparison.percent === null
    ? null
    : new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 1 }).format(periodComparison.percent);
  const comparisonText = !periodComparison.hasBaseline
    ? '上月無開銷'
    : periodComparison.direction === 'same'
      ? '→ 0% 與上月相同'
      : periodComparison.direction === 'up'
        ? `↗ ${comparisonPercent}% 較上月`
        : `↘ ${comparisonPercent}% 較上月少`;
  const chartColors = [
    '#e07a45', '#3f9ee8', '#e94c64', '#79bf5a',
    '#a274d6', '#e6b83f', '#2db7a3', '#6c72e8',
    '#d86baa', '#9a7152', '#46b8d8', '#a7bf45',
    '#f08a72', '#497f73', '#c75b87', '#7f8fdf',
  ];
  const categoryBreakdown = ledger.categories
    .map((category, index) => ({
      id: category.id,
      name: category.name,
      color: chartColors[index % chartColors.length],
      amount: analysisPeriodEntries
        .filter((entry) => entry.category_id === category.id)
        .reduce((total, entry) => total + entry.amount, 0),
    }))
    .filter((category) => category.amount > 0)
    .sort((left, right) => right.amount - left.amount);
  let chartCursor = 0;
  const chartSegments = categoryBreakdown.map((category) => {
    const startPercent = chartCursor;
    chartCursor += (category.amount / analysisExpenseTotal) * 100;
    return `${category.color} ${startPercent}% ${chartCursor}%`;
  });
  const pieBackground = chartSegments.length
    ? `conic-gradient(${chartSegments.join(', ')})`
    : 'conic-gradient(#dfe5dc 0 100%)';
  const chartLegend = categoryBreakdown.map((category) => `
    <li class="chart-legend-item" data-category-id="${escapeHtml(category.id)}" tabindex="0" aria-label="${escapeHtml(category.name)}，$${formatAmount(category.amount)}，長按查看細項">
      <span class="legend-color" style="background:${category.color}"></span>
      <span>${escapeHtml(category.name)}</span>
      <strong>${Math.round((category.amount / analysisExpenseTotal) * 100)}%</strong>
      <small>$${formatAmount(category.amount)}</small>
    </li>`).join('');
  const suggestions = periodEntries;
  const suggestionIndexById = new Map(
    suggestions.map((entry, index) => [entry.id, index]),
  );
  const categoryOptionsFor = (selectedId = null) => ledger.categories
    .filter((category) => !category.retiredAt || category.id === selectedId)
    .map((category) => `<option value="${escapeHtml(category.id)}" ${category.id === selectedId ? 'selected' : ''}>${escapeHtml(category.name)}</option>`)
    .join('');
  const categoryOptions = categoryOptionsFor();
  const isLedgerOwner = ledger.ownerId === user.id
    || ledger.members.some((member) => member.userId === user.id && member.role === 'owner');
  const merchantGroupsForAnalysis = merchantGroups.length
    ? merchantGroups
    : DEFAULT_MERCHANT_GROUPS;
  const countryBaselines = countryBaselinesFromSettings(
    financialOverview?.settings?.country_living_cost_baselines,
  );
  const defaultCategoryTags = ledger.categories
    .filter((category) => category.isDefault !== false)
    .map((category) => `<span>${escapeHtml(category.name)}</span>`)
    .join('');
  const customCategoryRows = ledger.categories
    .filter((category) => category.isDefault === false)
    .map((category) => `
      <li class="category-settings-row">
        <form class="category-settings-form" data-category-id="${escapeHtml(category.id)}">
          <label>
            <span class="sr-only">分類名稱</span>
            <input name="categoryName" type="text" maxlength="50" value="${escapeHtml(category.name)}" required />
          </label>
          <button class="secondary-button" type="submit">儲存</button>
          <button
            class="category-delete"
            type="button"
            data-action="delete-category"
            data-category-id="${escapeHtml(category.id)}"
          >刪除</button>
          <p class="form-status" aria-live="polite"></p>
          <div class="category-delete-replacement" hidden>
            <p>這個分類已有紀錄。選擇替代分類後，舊記帳與固定開銷會一起改歸，金額不變。</p>
            <select aria-label="刪除${escapeHtml(category.name)}後改歸的分類">
              <option value="">選擇替代分類</option>
              ${ledger.categories
    .filter((item) => item.id !== category.id && !item.retiredAt)
    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`)
    .join('')}
            </select>
            <button class="category-delete" type="button" data-action="delete-category-with-replacement">移轉並刪除</button>
          </div>
        </form>
      </li>`)
    .join('');
  const pleasureCategoryOptions = ledger.categories
    .filter((category) => !category.retiredAt)
    .map((category) => `<option value="${escapeHtml(category.id)}" ${category.analysisNature === 'pleasure' ? 'selected' : ''}>${escapeHtml(category.name)}</option>`)
    .join('');
  const merchantSettingsRows = merchantGroups.map((group) => `
    <li>
      <form class="merchant-settings-form" data-merchant-group-id="${escapeHtml(group.id)}">
        <input name="merchantName" type="text" maxlength="60" value="${escapeHtml(group.name)}" aria-label="店家名稱" required />
        <select name="merchantType" aria-label="店家類型">
          <option value="fast_food" ${group.groupType === 'fast_food' ? 'selected' : ''}>速食店</option>
          <option value="convenience" ${group.groupType === 'convenience' ? 'selected' : ''}>便利商店</option>
          <option value="other" ${group.groupType === 'other' ? 'selected' : ''}>其他分析店家</option>
        </select>
        <label class="merchant-credit-toggle"><input name="autoCreditCard" type="checkbox" ${group.autoCreditCard ? 'checked' : ''} /> 自動使用信用卡</label>
        <textarea name="aliases" rows="2" aria-label="店家別名，每行一個" placeholder="每行輸入一個別名">${escapeHtml(group.aliases.join('\n'))}</textarea>
        <div class="merchant-settings-actions">
          <button class="merchant-retire" type="button" data-action="retire-merchant-group">停用</button>
          <button class="secondary-button" type="submit">儲存規則</button>
        </div>
        <p class="form-status" aria-live="polite"></p>
      </form>
    </li>`).join('');
  const annualCycleStartMonthOptions = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    return `<option value="${month}" ${financialOverview?.settings.annual_cycle_start_month === month ? 'selected' : ''}>${month} 月</option>`;
  }).join('');
  const settingsDialog = `
    <dialog class="finance-dialog settings-dialog" id="ledger-settings-dialog">
      <div class="dialog-content">
        <div class="dialog-heading">
          <div><p class="eyebrow">帳本偏好</p><h2>設定</h2></div>
          <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
        </div>
        <section class="settings-section settings-collapsible-section">
          <button class="travel-mode-settings-link" type="button" data-action="open-travel-manager">
            <strong>出國模式</strong><small>建立旅程、設定扣打或查看過去旅遊開銷</small><span aria-hidden="true">›</span>
          </button>
        </section>
        ${isLedgerOwner ? `
          <section class="settings-section settings-collapsible-section">
            <details class="settings-collapsible" data-settings-section="cycle" ${existingSettingsSection === 'cycle' ? 'open' : ''}>
              <summary class="settings-collapsible-summary">
                <span class="settings-collapsible-copy">
                  <strong>帳務週期</strong>
                  <small>設定每期從每月幾日開始。</small>
                </span>
                <span class="settings-collapsible-toggle" aria-hidden="true"></span>
              </summary>
              <div class="settings-collapsible-content">
                <p class="dialog-note">可輸入 1–28 日；既有帳務週期與歷史紀錄不會被修改。</p>
                ${financialOverview ? `
                  <form class="cycle-settings-form" id="cycle-settings-form">
                    <label>每期從每月第
                      <input name="cycleStartDay" type="number" min="1" max="28" step="1" inputmode="numeric" value="${financialOverview.settings.cycle_start_day}" required />
                      日開始
                    </label>
                    <button class="small-primary-button" type="submit">儲存週期</button>
                    <p class="form-status" aria-live="polite"></p>
                  </form>` : '<p class="settings-unavailable">目前無法讀取帳務週期設定。</p>'}
              </div>
            </details>
          </section>
          <section class="settings-section settings-collapsible-section">
            <details class="settings-collapsible" data-settings-section="custom-category" ${existingSettingsSection === 'custom-category' ? 'open' : ''}>
              <summary class="settings-collapsible-summary">
                <span class="settings-collapsible-copy">
                  <strong>自訂分類</strong>
                  <small>新增後會出現在快速記帳及固定開銷的分類選單。</small>
                </span>
                <span class="settings-collapsible-toggle" aria-hidden="true"></span>
              </summary>
              <div class="settings-collapsible-content">
                <div class="default-category-tags" aria-label="預設分類">${defaultCategoryTags}</div>
                <ul class="category-settings-list">${customCategoryRows || '<li class="empty-category-settings">尚未新增自訂分類</li>'}</ul>
                <form class="category-create-form" id="category-create-form">
                  <input name="categoryName" type="text" maxlength="50" placeholder="例如：貸款" aria-label="新增分類名稱" required />
                  <button class="small-primary-button" type="submit">新增分類</button>
                  <p class="form-status" aria-live="polite"></p>
                </form>
                <p class="dialog-note">刪除分類不會刪除記帳紀錄；已使用的分類可選擇替代分類後刪除。</p>
              </div>
            </details>
          </section>
          <section class="settings-section settings-collapsible-section">
            <details class="settings-collapsible" data-settings-section="analysis" ${existingSettingsSection === 'analysis' ? 'open' : ''}>
              <summary class="settings-collapsible-summary">
                <span class="settings-collapsible-copy">
                  <strong>消費分析分類</strong>
                  <small>只需勾選快樂支出，其餘自動歸為維持生活。</small>
                </span>
                <span class="settings-collapsible-toggle" aria-hidden="true"></span>
              </summary>
              <div class="settings-collapsible-content">
                ${analysisSettingsSupported
                  ? `<form class="category-analysis-form" id="category-analysis-form">
                      <label for="pleasure-category-select">快樂支出分類</label>
                      <select id="pleasure-category-select" name="pleasureCategories" multiple size="4" aria-label="選擇快樂支出分類">${pleasureCategoryOptions}</select>
                      <button class="secondary-button" type="submit">儲存</button>
                      <p class="form-status" aria-live="polite">按住 Ctrl／⌘ 可複選；未選分類自動歸為維持生活。</p>
                    </form>`
                  : '<p class="settings-unavailable">執行 supabase-0004-expense-analysis.sql 後即可同步分析分類。</p>'}
              </div>
            </details>
          </section>
          <section class="settings-section settings-collapsible-section">
            <details class="settings-collapsible" data-settings-section="annual" ${existingSettingsSection === 'annual' ? 'open' : ''}>
              <summary class="settings-collapsible-summary">
                <span class="settings-collapsible-copy">
                  <strong>年度預估</strong>
                  <small>設定年度週期與預估年終、分紅。</small>
                </span>
                <span class="settings-collapsible-toggle" aria-hidden="true"></span>
              </summary>
              <div class="settings-collapsible-content">
                ${financialOverview?.settings.annualForecastSupported
                  ? `<form class="annual-forecast-form settings-annual-forecast-form" id="annual-forecast-form">
                      <label>年度週期從
                        <select name="annualCycleStartMonth" aria-label="年度週期起始月份">${annualCycleStartMonthOptions}</select>
                        開始
                      </label>
                      <label>預估年終
                        <input name="expectedBonusAmount" type="text" inputmode="text" autocomplete="off" value="${financialOverview.settings.annual_expected_bonus_amount || ''}" placeholder="例如 30000+5000" aria-label="預估年終" />
                      </label>
                      <label>預估分紅
                        <input name="expectedDividendAmount" type="text" inputmode="text" autocomplete="off" value="${financialOverview.settings.annual_expected_dividend_amount || ''}" placeholder="例如 10000" aria-label="預估分紅" />
                      </label>
                      <button class="secondary-button" type="submit">儲存年度預估</button>
                      <p class="form-status" aria-live="polite">可輸入數字或加減算式，例如 30000+5000。</p>
                    </form>`
                  : '<p class="settings-unavailable">請先執行 supabase-0011-annual-financial-forecast.sql 後即可設定。</p>'}
              </div>
            </details>
          </section>
          <section class="settings-section merchant-settings-section">
            <details class="merchant-settings-collapsible" data-settings-section="merchant" ${existingSettingsSection === 'merchant' ? 'open' : ''}>
              <summary>
                <span class="merchant-settings-summary-copy">
                  <strong>速食店、超商與別名</strong>
                  <small>${analysisSettingsSupported ? `已設定 ${merchantGroups.length} 組規則` : '需要資料庫升級'}</small>
                </span>
                <span class="settings-collapsible-toggle merchant-settings-summary-toggle" aria-hidden="true"></span>
              </summary>
              <div class="merchant-settings-content">
                <p>每行一個別名。可指定輸入這些店家時自動使用信用卡；規則只改變分析分組，不會修改原始記帳名稱。</p>
                ${analysisSettingsSupported ? `
                  <ul class="merchant-settings-list">${merchantSettingsRows}</ul>
                  <form class="merchant-create-form" id="merchant-create-form">
                    <input name="merchantName" type="text" maxlength="60" placeholder="店家名稱，例如：美廉社" required />
                    <select name="merchantType" aria-label="新店家類型">
                      <option value="convenience">便利商店</option>
                      <option value="fast_food">速食店</option>
                      <option value="other">其他分析店家</option>
                    </select>
                    <label class="merchant-credit-toggle"><input name="autoCreditCard" type="checkbox" /> 自動使用信用卡</label>
                    <textarea name="aliases" rows="2" placeholder="別名，每行一個"></textarea>
                    <button class="small-primary-button" type="submit">新增店家規則</button>
                    <p class="form-status" aria-live="polite"></p>
                  </form>` : '<p class="settings-unavailable">目前先使用內建店家規則；完成資料庫升級後即可自行管理。</p>'}
              </div>
            </details>
          </section>` : '<p class="settings-unavailable">只有帳本建立者可以修改分類、店家規則與週期。</p>'}
      </div>
    </dialog>`;
  const scheduledMonthOptionsFor = (selectedMonth = 1) => Array.from(
    { length: 12 },
    (_, index) => index + 1,
  ).map((month) => `<option value="${month}" ${month === Number(selectedMonth) ? 'selected' : ''}>${month} 月</option>`).join('');
  const fixedRuleScheduleLabel = (rule) => rule.recurrence_type === 'yearly'
    ? `每年 ${rule.scheduled_month} 月 ${rule.scheduled_day} 日`
    : `每月 ${rule.scheduled_day} 日`;
  const activeCategoryIds = new Set(
    ledger.categories.filter((category) => !category.retiredAt).map((category) => category.id),
  );
  const quickEntryTemplates = buildExpenseTemplates(
    entries.filter((entry) => activeCategoryIds.has(entry.category_id)),
  );
  const personalAmountsByEntryId = new Map(
    personalPeriodEntries.map((entry) => [entry.id, entry.amount]),
  );
  const dailyExpenseEntries = suggestions.filter((entry) => !entry.is_fixed);
  const dailyHistory = groupExpenseEntriesByDay(dailyExpenseEntries, personalAmountsByEntryId);
  const advancesByExpense = expenseAdvances.reduce((groups, advance) => {
    const existing = groups.get(advance.expenseEntryId) ?? [];
    existing.push(advance);
    groups.set(advance.expenseEntryId, existing);
    return groups;
  }, new Map());
  const historyDisplayLimit = readHistoryDisplayLimit();
  const historyRows = dailyHistory.map((day, index) => `
    <details class="day-expense-group" data-history-index="${index}" ${historyDisplayLimit !== 'all' && index >= Number(historyDisplayLimit) ? 'hidden' : ''}>
      <summary class="day-expense-summary">
        <span class="day-summary-date">
          <time datetime="${escapeHtml(day.key)}">${escapeHtml(day.key.replaceAll('-', '/'))}</time>
          <small>${escapeHtml(new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', weekday: 'short' }).format(new Date(day.occurredAt)))}・${day.entries.length} 筆</small>
        </span>
        <span class="day-payment-total day-total total-${dailyExpenseTotalTone(day.total)}"><small>總開銷</small><strong>$${formatAmount(day.total)}</strong></span>
        <span class="day-payment-total"><small>現金</small><strong>$${formatAmount(day.cashTotal)}</strong></span>
        <span class="day-payment-total"><small>信用卡</small><strong>$${formatAmount(day.creditCardTotal)}</strong></span>
        <span class="day-summary-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="day-expense-list">
        ${day.entries.map((entry) => `
          <div class="day-expense-row">
            <button
              class="day-expense-entry"
              type="button"
              ${entry.is_fixed
                ? `data-suggestion-index="${suggestionIndexById.get(entry.id)}"`
                : `data-action="open-expense-edit" data-dialog-id="expense-edit-${escapeHtml(entry.id)}"`}
              aria-label="${entry.is_fixed ? '複製' : '編輯'}開銷：${escapeHtml(entry.item_name)}"
            >
              <span class="entry-date">
                <time datetime="${escapeHtml(entry.occurred_at)}">${escapeHtml(formatEntryTime(entry.occurred_at))}</time>
              </span>
              <span class="entry-detail">
                <strong>${formatEntryAmount(entry)}・${escapeHtml(entry.item_name)}</strong>
                <small>${escapeHtml(categoryNames.get(entry.category_id) || '未分類')}・${escapeHtml(formatEntryPaymentMethod(entry))}${advancesByExpense.has(entry.id) ? `・代墊 $${formatAmount(advancesByExpense.get(entry.id).reduce((total, advance) => total + advance.amount, 0))}` : ''}</small>
              </span>
            </button>
            ${entry.is_fixed ? '<span class="fixed-entry-indicator" aria-label="固定開銷，請至固定開銷面板管理">固定</span>' : `
              <button
                class="expense-entry-delete"
                type="button"
                data-action="delete-expense"
                data-entry-id="${escapeHtml(entry.id)}"
                data-entry-name="${escapeHtml(entry.item_name)}"
                data-entry-amount="${entry.amount}"
                aria-label="刪除開銷：${escapeHtml(entry.item_name)}"
                title="刪除這筆開銷"
              ><span aria-hidden="true">🗑</span></button>`}
          </div>`).join('')}
      </div>
    </details>`).join('');
  const expenseEditDialogs = suggestions
    .filter((entry) => !entry.is_fixed)
    .map((entry) => `
      <dialog class="finance-dialog expense-edit-dialog" id="expense-edit-${escapeHtml(entry.id)}">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">每日開銷</p><h2>編輯開銷</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <form class="expense-edit-form" data-entry-id="${escapeHtml(entry.id)}">
            <label>項目名稱
              <input name="itemName" type="text" maxlength="100" value="${escapeHtml(entry.item_name)}" required />
            </label>
            <label>金額（TWD）
              <input name="amount" type="number" min="1" step="1" inputmode="numeric" value="${entry.amount}" required />
            </label>
            <label>分類
              <select name="categoryId" required>${categoryOptionsFor(entry.category_id)}</select>
            </label>
            <label>付款方式
              <select name="paymentMethod" required>
                <option value="cash" ${entry.payment_method === 'cash' ? 'selected' : ''}>現金</option>
                <option value="credit_card" ${entry.payment_method === 'credit_card' ? 'selected' : ''}>信用卡</option>
              </select>
            </label>
            <label class="edit-form-wide">日期與時間
              <input name="occurredAt" type="datetime-local" value="${toDateTimeLocalValue(new Date(entry.occurred_at))}" required />
            </label>
            <label class="edit-form-wide">細項
              <textarea name="itemDetail" maxlength="200" rows="4" placeholder="可逐行輸入細項、金額或計算方式">${escapeHtml(entry.item_detail ?? '')}</textarea>
            </label>
            <div class="edit-form-wide expense-edit-toggle-row">
              <label class="daily-average-toggle">
                <input name="includeInDailyAverage" type="checkbox" ${entry.include_in_daily_average !== false ? 'checked' : ''} />
                <span>納入日常平均開銷</span>
              </label>
              <label class="reimbursement-edit-toggle">
                <input name="isReimbursement" type="checkbox" ${entry.is_reimbursement ? 'checked' : ''} />
                <span>收回款</span>
              </label>
            </div>
            <p class="form-status edit-form-wide" aria-live="polite"></p>
            <div class="dialog-actions edit-form-wide">
              <button
                class="fixed-rule-delete"
                type="button"
                data-action="delete-expense"
                data-entry-id="${escapeHtml(entry.id)}"
                data-entry-name="${escapeHtml(entry.item_name)}"
                data-entry-amount="${entry.amount}"
              >刪除</button>
              <button
                class="secondary-button"
                type="button"
                data-action="duplicate-expense"
                data-suggestion-index="${suggestionIndexById.get(entry.id)}"
              >複製一筆</button>
              ${financialOverview?.expenseAdvancesSupported ? `
                <button
                  class="secondary-button"
                  type="button"
                  data-action="open-advance-dialog"
                  data-dialog-id="advance-expense-${escapeHtml(entry.id)}"
                >${advancesByExpense.has(entry.id) ? '管理代墊' : '設為代墊'}</button>` : ''}
              <button class="small-primary-button" type="submit">儲存變更</button>
            </div>
          </form>
        </div>
      </dialog>`).join('');
  const advanceExpenseDialogs = suggestions
    .filter((entry) => !entry.is_fixed)
    .map((entry) => {
      const entryAdvances = advancesByExpense.get(entry.id) ?? [];
      const advancedAmount = entryAdvances.reduce((total, advance) => total + advance.amount, 0);
      const availableAmount = Math.max(0, entry.amount - advancedAmount);
      const existingRows = entryAdvances.map((advance) => `
        <li>
          <button type="button" class="advance-existing-open" data-action="open-advance-dialog" data-dialog-id="advance-detail-${escapeHtml(advance.id)}">
            <span><strong>${escapeHtml(advance.debtorName)}</strong><small>${advance.status === 'settled' ? '已全額收回' : `待收 $${formatAmount(advance.outstandingAmount)}`}</small></span>
            <strong>$${formatAmount(advance.amount)}</strong>
          </button>
        </li>`).join('');
      return `
        <dialog class="finance-dialog advance-expense-dialog" id="advance-expense-${escapeHtml(entry.id)}">
          <div class="dialog-content">
            <div class="dialog-heading">
              <div><p class="eyebrow">共同消費</p><h2>${escapeHtml(entry.item_name)}・$${formatAmount(entry.amount)}</h2></div>
              <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
            </div>
            <p class="dialog-note">實際付款仍保留 $${formatAmount(entry.amount)} 供${entry.payment_method === 'cash' ? '現金' : '信用卡'}對帳；收到代墊款後，消費分析才會扣除實際收回金額。</p>
            <ul class="advance-existing-list">${existingRows || '<li class="empty-money-list">這筆開銷尚未設定代墊。</li>'}</ul>
            ${availableAmount > 0 ? `
              <form class="advance-create-form" data-entry-id="${escapeHtml(entry.id)}" data-available-amount="${availableAmount}">
                <label>代墊對象<input name="debtorName" type="text" maxlength="80" placeholder="例如寶貝" required /></label>
                <label>代墊金額<input name="amount" type="number" min="1" max="${availableAmount}" step="1" inputmode="numeric" value="${Math.floor(availableAmount / 2) || availableAmount}" required /></label>
                <label class="edit-form-wide">預計收回日期（選填）<span class="advance-date-control"><input name="expectedOn" type="date" /></span></label>
                <p class="form-status edit-form-wide" aria-live="polite"></p>
                <button class="small-primary-button edit-form-wide" type="submit">儲存代墊</button>
              </form>` : '<p class="dialog-note">這筆開銷的全部金額已分配為代墊。</p>'}
          </div>
        </dialog>`;
    }).join('');

  const periodLabel = `${formatPeriodDate(periodStart)}－${formatPeriodDate(new Date(periodEnd.getTime() - 1))}`;
  const periodMonthLabel = new Intl.DateTimeFormat('zh-TW', {
    year: 'numeric',
    month: 'long',
  }).format(periodStart);
  const periodShortDate = new Intl.DateTimeFormat('zh-TW', {
    month: 'numeric',
    day: 'numeric',
  });
  const periodShortLabel = `${periodShortDate.format(periodStart)}－${periodShortDate.format(new Date(periodEnd.getTime() - 1))}`;
  // 未來週期採預覽模式，可直接往下一期瀏覽；尚未儲存的週期會沿用上一期設定。
  const canGoNext = Boolean(financialOverview && nextStartsOn);
  const expenseAnalysis = financialOverview ? buildExpenseAnalysis({
    period: {
      startsOn: financialOverview.period.starts_on,
      endsOn: financialOverview.period.ends_on,
    },
    previousPeriod: previousPeriodForAnalysis,
    currentEntries: analysisPersonalEntries,
    previousEntries: previousAnalysisEntries,
    fixedExpenses: fixedExpensesForSummary,
    categories: ledger.categories,
    merchantGroups: merchantGroupsForAnalysis,
    countryBaselines,
  }) : null;
  const analysisPage = expenseAnalysis ? renderExpenseAnalysis({
    analysis: expenseAnalysis,
    annualForecast,
    annualForecastSupported: financialOverview?.settings.annualForecastSupported === true,
    periodMonthLabel,
    periodLabel,
    canGoNext,
    chartColors,
    savingsAmount,
    savingsRate,
    savingsBreakdown: calculatedSummary ? {
      totalIncome: calculatedSummary.totalIncome,
      cashExpense: calculatedSummary.netCashOutflowTotal,
      cashInvestment: calculatedSummary.cashInvestmentTotal,
      cardInvestment: cardInvestmentAmount,
      livingCardBill: calculatedSummary.livingCardBillAmount,
      cashFlowAmount: calculatedSummary.cashFlowAmount,
      cashFixedExpense: calculatedSummary.cashFixedExpenseTotal,
    } : null,
  }) : '';
  const salaryAmount = financialOverview?.period.salary_amount ?? 0;
  const otherIncomeTotal = calculatedSummary?.otherIncomeTotal ?? 0;
  const previousCardBillAmount = financialOverview?.period.previous_card_bill_zero_confirmed
    ? 0
    : financialOverview?.period.previous_card_bill_amount;
  const previousCardBillNote = financialOverview?.period.previous_card_bill_amount === null
    && !financialOverview?.period.previous_card_bill_zero_confirmed
    ? '未輸入，按 NT$ 0 計入本期可存額'
    : `上期實際帳單${cardInvestmentAmount ? `・其中投資 $${formatAmount(cardInvestmentAmount)}` : ''}・已納入本期現金變動`;
  const savingsExpenseTotal = calculatedSummary
    ? calculatedSummary.netCashOutflowTotal
      + calculatedSummary.cashFixedExpenseTotal
      + calculatedSummary.livingCardBillAmount
    : null;
  const savingsSummaryMarkup = financialOverview ? `
      <section class="savings-summary-panel" data-mobile-section="overview" aria-label="本期可存額">
        <div class="savings-summary-card${savingsAmount !== null && savingsAmount < 0 ? ' is-negative' : ''}">
          <header class="savings-summary-heading">
            <span>本月收支結餘</span>
            <div><strong>${savingsAmount === null ? '—' : formatAmount(savingsAmount)}</strong><small class="savings-rate${savingsRateClass}">${savingsRateLabel || '儲蓄率 —'}</small></div>
          </header>
          <div class="savings-summary-breakdown" aria-label="本期可存額計算">
            <div class="savings-summary-equation"><span>收入 <strong>${totalIncome === null ? '—' : formatAmount(totalIncome)}</strong></span><b>−</b><span>總開銷 <strong>${savingsExpenseTotal === null ? '—' : formatAmount(savingsExpenseTotal)}</strong></span></div>
            <div class="savings-summary-details"><span>固定現金開銷 ${formatAmount(calculatedSummary?.cashFixedExpenseTotal ?? 0)}</span><span>＋ 現金開銷 ${formatAmount(calculatedSummary?.netCashOutflowTotal ?? 0)}</span><span>＋ 信用卡應繳（不含投資） ${formatAmount(calculatedSummary?.livingCardBillAmount ?? 0)}</span>${cardInvestmentAmount ? `<span>帳單投資另列 ${formatAmount(cardInvestmentAmount)}</span>` : ''}<span>現金淨變動 ${formatAmount(calculatedSummary?.cashFlowAmount ?? 0)}（含投資現金流）</span></div>
          </div>
        </div>
      </section>` : '';
  const supportsFixedExpenseScheduling = financialOverview?.fixedExpenseSchedulingSupported === true;
  const otherIncomeList = financialOverview?.otherIncomeEntries.map((income) => `
    <li>
      <span>${escapeHtml(income.name)}</span>
      <span class="money-list-actions"><strong>+$${formatAmount(income.amount)}</strong><button class="money-list-delete" type="button" data-action="delete-other-income" data-income-id="${escapeHtml(income.id)}" data-income-name="${escapeHtml(income.name)}" data-income-amount="${income.amount}" aria-label="刪除其他收入：${escapeHtml(income.name)}">刪除</button></span>
    </li>`).join('') || '';
  const outstandingAdvanceTotal = expenseAdvances
    .reduce((total, advance) => total + advance.outstandingAmount, 0);
  const visibleExpenseAdvances = advancesVisibleInPeriod(
    expenseAdvances,
    financialOverview?.period.starts_on,
    financialOverview?.period.ends_on,
  );
  const expenseForAdvance = (advance) => advance.expense
    ?? analysisEntries.find((entry) => entry.id === advance.expenseEntryId)
    ?? { item_name: '原始開銷', amount: advance.amount, occurred_at: advance.createdAt };
  const advanceOverviewRows = [...visibleExpenseAdvances]
    .sort((left, right) => {
      if (left.status === 'settled' && right.status !== 'settled') return 1;
      if (left.status !== 'settled' && right.status === 'settled') return -1;
      return right.createdAt.localeCompare(left.createdAt);
    })
    .map((advance) => {
      const expense = expenseForAdvance(advance);
      const statusLabel = advance.status === 'settled'
        ? '已收回'
        : advance.status === 'partial'
          ? '部分收回'
          : '待收';
      return `
        <li>
          <button type="button" data-action="open-advance-dialog" data-dialog-id="advance-detail-${escapeHtml(advance.id)}">
            <span class="advance-person-mark" aria-hidden="true">${escapeHtml(Array.from(advance.debtorName)[0] || '代')}</span>
            <span class="advance-row-copy">
              <strong>${escapeHtml(advance.debtorName)}・${escapeHtml(expense.item_name)}</strong>
              <small>${escapeHtml(formatEntryDate(expense.occurred_at))}・${statusLabel}</small>
            </span>
            <span class="advance-row-amount"><strong>$${formatAmount(advance.outstandingAmount)}</strong><small>原代墊 $${formatAmount(advance.amount)}</small></span>
          </button>
        </li>`;
    }).join('');
  const advanceDetailDialogs = expenseAdvances.map((advance) => {
    const expense = expenseForAdvance(advance);
    const otherAdvanceAmount = (advancesByExpense.get(advance.expenseEntryId) ?? [])
      .filter((candidate) => candidate.id !== advance.id)
      .reduce((total, candidate) => total + candidate.amount, 0);
    const maximumEditableAmount = Math.max(advance.amount, expense.amount - otherAdvanceAmount);
    const minimumEditableAmount = Math.max(1, advance.receivedAmount);
    const repaymentRows = advance.repayments.map((repayment) => `
      <li><span>${escapeHtml(formatEntryDate(repayment.receivedAt))}・${repayment.receiptMethod === 'cash' ? '現金' : '轉帳'}</span><strong>+$${formatAmount(repayment.amount)}</strong></li>`).join('');
    return `
      <dialog class="finance-dialog advance-detail-dialog" id="advance-detail-${escapeHtml(advance.id)}">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">代墊紀錄</p><h2>${escapeHtml(advance.debtorName)}・${escapeHtml(expense.item_name)}</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <dl class="fixed-detail-list">
            <div><dt>實際支付</dt><dd>$${formatAmount(expense.amount)}</dd></div>
            <div><dt>代墊金額</dt><dd>$${formatAmount(advance.amount)}</dd></div>
            <div><dt>已收回</dt><dd>$${formatAmount(advance.receivedAmount)}</dd></div>
            <div><dt>尚待收回</dt><dd>$${formatAmount(advance.outstandingAmount)}</dd></div>
          </dl>
          <div class="dialog-subsection">
            <h3>編輯代墊</h3>
            <form class="advance-edit-form" data-advance-id="${escapeHtml(advance.id)}" data-minimum-amount="${minimumEditableAmount}" data-maximum-amount="${maximumEditableAmount}">
              <label>代墊對象<input name="debtorName" type="text" maxlength="80" value="${escapeHtml(advance.debtorName)}" required /></label>
              <label>代墊金額<input name="amount" type="number" min="${minimumEditableAmount}" max="${maximumEditableAmount}" step="1" inputmode="numeric" value="${advance.amount}" required /></label>
              <label class="edit-form-wide">預計收回日期（選填）<span class="advance-date-control"><input name="expectedOn" type="date" value="${escapeHtml(advance.expectedOn ?? '')}" /></span></label>
              <p class="form-status edit-form-wide" aria-live="polite"></p>
              <button class="small-primary-button edit-form-wide" type="submit">儲存代墊變更</button>
            </form>
          </div>
          <div class="dialog-subsection">
            <h3>收回紀錄</h3>
            <ul class="money-list">${repaymentRows || '<li class="empty-money-list">尚未收到代墊款</li>'}</ul>
          </div>
          ${advance.outstandingAmount > 0 ? `
            <form class="advance-repayment-form" data-advance-id="${escapeHtml(advance.id)}" data-outstanding-amount="${advance.outstandingAmount}">
              <label>本次收回金額<input name="amount" type="number" min="1" max="${advance.outstandingAmount}" step="1" inputmode="numeric" value="${advance.outstandingAmount}" required /></label>
              <label>收款方式<select name="receiptMethod"><option value="bank_transfer">轉帳</option><option value="cash">現金</option></select></label>
              <label class="edit-form-wide">收到日期與時間<input name="receivedAt" type="datetime-local" value="${toDateTimeLocalValue()}" required /></label>
              <p class="form-status edit-form-wide" aria-live="polite"></p>
              <button class="small-primary-button edit-form-wide" type="submit">記錄收回</button>
            </form>` : '<p class="advance-settled-note">✓ 這筆代墊已全額收回</p>'}
        </div>
      </dialog>`;
  }).join('');
  const fixedExpenseList = financialOverview?.fixedExpenseRules.map((rule) => `
    <li class="fixed-rule-row fixed-rule-sortable" data-rule-id="${escapeHtml(rule.id)}">
      <button
        class="fixed-rule-grip"
        type="button"
        data-action="drag-fixed-expense"
        aria-label="拖曳調整${escapeHtml(rule.item_name)}的位置"
        ${supportsFixedExpenseScheduling ? '' : 'disabled'}
      ><span aria-hidden="true">⠿</span></button>
      <button
        class="fixed-rule-open"
        type="button"
        data-action="open-fixed-expense"
        data-dialog-id="fixed-rule-detail-${escapeHtml(rule.id)}"
        aria-label="查看固定開銷：${escapeHtml(rule.item_name)}"
      >
        <span class="fixed-rule-icon" aria-hidden="true">${escapeHtml((categoryNames.get(rule.category_id) || '固').slice(0, 1))}</span>
        <span class="fixed-rule-name"><strong>${escapeHtml(rule.item_name)}</strong><small>${escapeHtml(fixedRuleScheduleLabel(rule))}・${rule.payment_method === 'cash' ? '現金' : '信用卡'}</small></span>
        <strong class="fixed-rule-amount">$${formatAmount(rule.amount)}</strong>
      </button>
    </li>`).join('') || '';
  const historicalFixedExpenseList = periodEntries
    .filter((entry) => entry.is_fixed)
    .map((entry) => `
      <li class="fixed-rule-row">
        <div class="historical-fixed-row">
          <span class="fixed-rule-icon" aria-hidden="true">${escapeHtml((categoryNames.get(entry.category_id) || '固').slice(0, 1))}</span>
          <span class="fixed-rule-name"><strong>${escapeHtml(entry.item_name)}</strong><small>${escapeHtml(formatEntryDate(entry.occurred_at))}・${entry.payment_method === 'cash' ? '現金' : '信用卡'}</small></span>
          <strong class="fixed-rule-amount">$${formatAmount(entry.amount)}</strong>
        </div>
      </li>`).join('');
  const displayedFixedExpenseList = isHistoricalPeriod ? historicalFixedExpenseList : fixedExpenseList;
  const fixedExpenseDialogs = financialOverview?.fixedExpenseRules.map((rule) => `
    <dialog class="finance-dialog fixed-detail-dialog" id="fixed-rule-detail-${escapeHtml(rule.id)}">
      <div class="dialog-content">
        <div class="dialog-heading">
          <div><p class="eyebrow">${escapeHtml(periodMonthLabel)}固定開銷</p><h2>編輯固定開銷</h2></div>
          <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
        </div>
        <form class="fixed-edit-form" data-rule-id="${escapeHtml(rule.id)}">
          <label class="edit-form-wide">項目名稱
            <input name="itemName" type="text" maxlength="100" value="${escapeHtml(rule.item_name)}" required />
          </label>
          <label>固定金額（TWD）
            <input name="amount" type="number" min="1" step="1" inputmode="numeric" value="${rule.amount}" required />
          </label>
          <label>產生頻率
            <select name="recurrenceType" required>
              <option value="monthly" ${rule.recurrence_type !== 'yearly' ? 'selected' : ''}>每月</option>
              <option value="yearly" ${rule.recurrence_type === 'yearly' ? 'selected' : ''} ${supportsFixedExpenseScheduling ? '' : 'disabled'}>每年</option>
            </select>
          </label>
          <label data-annual-month ${rule.recurrence_type === 'yearly' ? '' : 'hidden'}>扣款月份
            <select name="scheduledMonth" ${rule.recurrence_type === 'yearly' ? '' : 'disabled'}>${scheduledMonthOptionsFor(rule.scheduled_month ?? 1)}</select>
          </label>
          <label>扣款日
            <input name="scheduledDay" type="number" min="1" max="28" step="1" inputmode="numeric" value="${rule.scheduled_day}" required />
          </label>
          <label>分類
            <select name="categoryId" required>${categoryOptionsFor(rule.category_id)}</select>
          </label>
          <label>付款方式
            <select name="paymentMethod" required>
              <option value="cash" ${rule.payment_method === 'cash' ? 'selected' : ''}>現金</option>
              <option value="credit_card" ${rule.payment_method === 'credit_card' ? 'selected' : ''}>信用卡</option>
            </select>
          </label>
          <p class="dialog-note edit-form-wide">項目、日期與付款方式會沿用到未來週期；金額可只套用本期，其他月份不會被改寫。</p>
          <p class="form-status edit-form-wide" aria-live="polite"></p>
          <div class="dialog-actions edit-form-wide">
            <button
              class="fixed-rule-delete"
              type="button"
              data-action="delete-fixed-expense"
              data-rule-id="${escapeHtml(rule.id)}"
              data-rule-name="${escapeHtml(rule.item_name)}"
            >刪除這筆固定開銷</button>
            <button class="secondary-button" type="button" data-action="close-dialog">取消</button>
            <button class="small-primary-button" type="submit">儲存變更</button>
          </div>
        </form>
      </div>
    </dialog>`).join('') || '';
  const mobileFinanceHeading = `
    <header class="mobile-finance-heading">
      <button class="mobile-finance-back" type="button" data-action="close-mobile-finance" aria-label="返回本期總覽">‹</button>
      <div>
        <p class="eyebrow">帳務管理</p>
        <h2>收入、帳單與固定開銷</h2>
      </div>
    </header>`;
  const financialPanel = financialOverview ? `
    <section class="finance-panel" id="financial-management-section" data-mobile-section="finance">
      ${mobileFinanceHeading}
      <section class="income-overview-section">
        <div class="finance-overview-heading">
          <div>
            <h2>本期收入</h2>
            <p>${escapeHtml(periodMonthLabel)}・合計 NT$ ${formatAmount(totalIncome)}</p>
          </div>
          ${isHistoricalPeriod ? '<span class="period-read-only">歷史紀錄</span>' : ''}
        </div>
        <div
          class="income-overview-card"
          ${canEditPeriodFinance
            ? 'data-action="open-income-dialog" role="button" tabindex="0" aria-label="編輯本期收入與帳單"'
            : ''}
        >
          <div class="income-total-row"><span>本期收入合計</span><strong>$ ${formatAmount(totalIncome)}</strong></div>
          <div class="income-breakdown">
            <div><span class="income-marker salary-marker">＋</span><span><small>薪資收入</small><strong>$ ${formatAmount(salaryAmount)}</strong></span></div>
            <div><span class="income-marker other-marker">＋</span><span><small>其他收入</small><strong>$ ${formatAmount(otherIncomeTotal)}</strong></span></div>
          </div>
          <div class="income-limit-row${financialOverview.period.living_expense_limit_amount == null ? ' is-unset' : ''}">
            <span>本期生活開銷上限（不含固定開銷）</span>
            <strong>${financialOverview.period.living_expense_limit_amount == null
    ? '尚未設定'
    : `$ ${formatAmount(financialOverview.period.living_expense_limit_amount)}`}</strong>
          </div>
        </div>
      </section>
      <section class="card-bill-overview-section">
        <button
          class="credit-card-payment-card"
          type="button"
          ${canEditPeriodFinance ? 'data-action="open-income-dialog"' : 'disabled'}
          aria-label="更新本月信用卡繳納"
        >
          <span class="credit-card-payment-copy">
            <strong>本月信用卡繳納</strong>
            <small>${escapeHtml(previousCardBillNote)}</small>
          </span>
          <strong class="credit-card-payment-amount">NT$ ${formatAmount(previousCardBillAmount ?? 0)}</strong>
        </button>
      </section>
      <section class="advance-overview-section">
        <div class="finance-overview-heading">
          <div>
            <h2>待收代墊</h2>
            <p>全部待收 NT$ ${formatAmount(outstandingAdvanceTotal)}・本期已收 NT$ ${formatAmount(advanceRepaymentTotal)}</p>
          </div>
          ${financialOverview.expenseAdvancesSupported
            ? '<span class="period-read-only">從開銷紀錄設定</span>'
            : '<span class="period-read-only">需要資料庫升級</span>'}
        </div>
        ${financialOverview.expenseAdvancesSupported ? `
          <ul class="advance-overview-list">${advanceOverviewRows || '<li class="advance-empty-state">尚無代墊紀錄。需要時可從開銷紀錄打開該筆帳目並設為代墊。</li>'}</ul>`
          : '<p class="advance-migration-note">請在 Supabase SQL Editor 執行 <code>supabase-0005-expense-advances.sql</code>。</p>'}
      </section>
      <section class="fixed-overview-section">
        <div class="finance-overview-heading">
          <div>
            <h2>每期固定開銷</h2>
            <p>${escapeHtml(periodMonthLabel)}・合計 NT$ ${formatAmount(fixedExpenseTotal)}／期</p>
          </div>
          ${!isHistoricalPeriod
            ? '<button class="text-action" type="button" data-action="open-fixed-rule-dialog">＋ 新增</button>'
            : '<span class="period-read-only">實際產生</span>'}
        </div>
        <ul class="fixed-overview-list" data-reorderable="${!isHistoricalPeriod && supportsFixedExpenseScheduling ? 'true' : 'false'}">${displayedFixedExpenseList || `<li class="fixed-empty-state">${isHistoricalPeriod ? '這個週期沒有已產生的固定開銷。' : '尚未設定固定開銷，點「＋新增」開始設定。'}</li>`}</ul>
        <p class="fixed-credit-card-total">本期固定開銷信用卡消費：NT$ ${formatAmount(fixedCreditCardExpenseTotal)}</p>
        ${!isHistoricalPeriod && !supportsFixedExpenseScheduling
          ? '<p class="fixed-scheduling-note">執行資料庫升級後，即可拖曳排序並新增每年固定開銷。</p>'
          : '<p class="form-status fixed-order-status" id="fixed-order-status" aria-live="polite"></p>'}
      </section>

      <dialog class="finance-dialog" id="income-dialog">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">${escapeHtml(periodMonthLabel)}</p><h2>更新收入與帳單</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <form class="compact-form period-finance-form" id="period-finance-form">
            <label>本期薪水
              <input name="salaryAmount" type="text" inputmode="text" pattern="[0-9+＋\\-－\\s]+" value="${financialOverview.period.salary_amount}" required />
            </label>
            <label>上期信用卡帳單
              <input id="previous-card-bill" name="previousCardBillAmount" type="text" inputmode="text" pattern="[0-9+＋\\-－\\s]+" value="${financialOverview.period.previous_card_bill_amount ?? ''}" placeholder="未輸入視為 0" />
            </label>
            ${financialOverview.cardInvestmentSupported ? `<label>上期帳單中的投資金額
              <input name="previousCardInvestmentAmount" type="text" inputmode="text" pattern="[0-9+＋\\-－\\s]+" value="${financialOverview.period.previous_card_investment_amount || ''}" placeholder="沒有則留空" />
            </label>
            <p class="form-helper">只填上期信用卡帳單內的投資金額；結餘不扣這部分，現金淨變動仍扣整張帳單。</p>` : '<p class="form-helper">帳單投資金額需先執行 supabase-0016-card-bill-investment.sql 升級檔。</p>'}
            <label>本期生活開銷上限（不含固定開銷）
              <input name="livingExpenseLimitAmount" type="text" inputmode="text" pattern="[0-9+＋\\-－\\s]+" value="${financialOverview.period.living_expense_limit_amount ?? ''}" placeholder="未設定" />
            </label>
            <p class="form-helper">儲存後，本期薪水會自動作為後續週期的預設薪水。</p>
            <button class="small-primary-button" type="submit">儲存本期資料</button>
            <p class="form-status" id="period-finance-status" aria-live="polite"></p>
          </form>
          <div class="dialog-subsection">
            <h3>其他收入</h3>
            <ul class="money-list">${otherIncomeList || '<li class="empty-money-list">本期尚無其他收入</li>'}</ul>
            <form class="inline-money-form" id="other-income-form">
              <input name="name" type="text" maxlength="100" placeholder="收入名稱" aria-label="其他收入名稱" required />
              <input name="amount" type="text" inputmode="text" pattern="[0-9+＋\\-－\\s]+" placeholder="金額或算式" aria-label="其他收入金額" required />
              <button class="secondary-button" type="submit">新增</button>
              <p class="form-status" id="other-income-status" aria-live="polite"></p>
            </form>
          </div>
        </div>
      </dialog>

      <dialog class="finance-dialog" id="fixed-rule-dialog">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">每期自動產生</p><h2>新增固定開銷</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <form class="fixed-rule-form" id="fixed-rule-form">
            <input name="itemName" type="text" maxlength="100" placeholder="項目，例如房租" aria-label="固定開銷項目" required />
            <input name="amount" type="number" min="1" step="1" inputmode="numeric" placeholder="金額" aria-label="固定開銷金額" required />
            <select name="categoryId" aria-label="固定開銷分類" required>${categoryOptions}</select>
            <select name="paymentMethod" aria-label="固定開銷付款方式" required>
              <option value="cash">現金</option>
              <option value="credit_card">信用卡</option>
            </select>
            <label>頻率
              <select name="recurrenceType" aria-label="固定開銷產生頻率" required>
                <option value="monthly">每月</option>
                <option value="yearly" ${supportsFixedExpenseScheduling ? '' : 'disabled'}>每年</option>
              </select>
            </label>
            <label data-annual-month hidden>月份
              <select name="scheduledMonth" aria-label="年度固定開銷月份" disabled>${scheduledMonthOptionsFor(1)}</select>
            </label>
            <label>日期<input name="scheduledDay" type="number" min="1" max="28" step="1" inputmode="numeric" value="5" aria-label="固定開銷產生日" required />日</label>
            <button class="secondary-button" type="submit">新增固定開銷</button>
            <p class="form-status" id="fixed-rule-status" aria-live="polite"></p>
          </form>
        </div>
      </dialog>
      ${fixedExpenseDialogs}
      ${advanceDetailDialogs}
    </section>` : `
    <section class="finance-panel migration-notice" id="financial-management-section" data-mobile-section="finance">
      ${mobileFinanceHeading}
      <p class="eyebrow">需要資料庫升級</p>
      <h2>啟用完整本期總覽</h2>
      <p>請在 Supabase SQL Editor 執行 <code>supabase-0002-financial-overview.sql</code>，即可同步本期薪水、其他收入、上期信用卡帳單、固定開銷與可存額。</p>
    </section>`;

  app.innerHTML = `
    <main class="ledger-home" data-mobile-view="${preferredMobileView}">
      <header class="top-bar">
        <span class="user-avatar" title="${escapeHtml(userEmail)}" aria-label="目前使用者：${escapeHtml(userEmail)}">${escapeHtml(userInitial)}</span>
        <details class="user-menu">
          <summary aria-label="開啟帳號選單">…</summary>
          <div class="user-menu-popover">
            <p>${escapeHtml(userEmail)}</p>
            <button class="menu-action" type="button" data-action="open-ledger-settings">帳本設定</button>
            <button class="menu-sign-out" type="button" id="sign-out">登出</button>
          </div>
        </details>
      </header>
      ${settingsDialog}
      ${financialOverview ? `
        <section class="period-navigation" data-mobile-section="overview" aria-label="切換帳務月份">
          <div class="period-switcher">
            <button type="button" data-period-direction="previous" aria-label="查看上一個月">‹</button>
            <span><strong>${escapeHtml(periodMonthLabel)}</strong><small>${escapeHtml(periodShortLabel)}</small></span>
            <button type="button" data-period-direction="next" aria-label="查看下一個月" ${canGoNext ? '' : 'disabled'}>›</button>
          </div>
          <div class="period-comparison comparison-${periodComparison.direction}">${escapeHtml(comparisonText)}</div>
        </section>` : ''}
      ${dailyLivingBudgetMarkup}
      <section class="chart-panel chart-panel-action" id="period-overview-section" data-mobile-section="overview" data-action="open-analysis" role="button" tabindex="0" aria-label="本期開銷分類占比，開啟七項消費分析">
        <div class="chart-heading">
          <p class="eyebrow">本期總覽</p>
          <span>${escapeHtml(periodLabel)}</span>
        </div>
        <div class="chart-body">
          <div class="expense-pie" role="img" aria-label="本期分類圓餅圖" style="background:${pieBackground}">
            <div><span>個人開銷</span><strong>$${formatAmount(analysisExpenseTotal)}</strong></div>
          </div>
          <div class="chart-legend-wrap">
            <ul class="chart-legend">${chartLegend || '<li class="empty-chart">新增開銷後會顯示分類占比</li>'}</ul>
            <div class="chart-category-popover" id="chart-category-popover" role="dialog" aria-label="分類開銷細項" hidden></div>
          </div>
        </div>
        <span class="chart-enter-hint">查看七項消費分析 <span aria-hidden="true">›</span></span>
      </section>
      <section class="summary-panel" data-mobile-section="overview" aria-label="本期帳務摘要">
        <button class="summary-mobile-open" type="button" data-action="open-mobile-finance" aria-label="開啟帳務管理，查看與編輯收入、信用卡繳納及固定開銷"></button>
        <div><span>本期收入</span><strong>${totalIncome === null ? '—' : `$${formatAmount(totalIncome)}`}</strong></div>
        <div class="summary-expense-trigger summary-cash-trigger" role="button" tabindex="0" aria-label="現金開銷 ${cashSummaryDisplayAmount}，長按半秒查看清單" aria-expanded="false" aria-controls="summary-cash-popover"><span>現金開銷</span><strong>${cashSummaryDisplayAmount}</strong></div>
        <div class="summary-expense-trigger summary-credit-card-trigger" role="button" tabindex="0" aria-label="信用卡開銷 $${formatAmount(creditCardTotal)}，長按半秒查看清單" aria-expanded="false" aria-controls="summary-credit-card-popover"><span>信用卡開銷</span><strong>$${formatAmount(creditCardTotal)}</strong></div>
        <div><span>總開銷</span><strong>$${formatAmount(personalNonFixedExpenseTotal)}</strong></div>
        <div><span>本期固定開銷</span><strong>${fixedExpenseTotal === null ? '—' : `$${formatAmount(fixedExpenseTotal)}`}</strong></div>
        <div class="summary-expense-trigger summary-investment-trigger" role="button" tabindex="0" aria-label="投資 $${formatAmount(investmentTotal)}，${investmentCashEffect}，長按半秒查看清單" aria-expanded="false" aria-controls="summary-investment-popover"><span>投資</span><strong>$${formatAmount(investmentTotal)}</strong><small class="investment-cash-effect">${investmentCashEffect}</small></div>
        <div class="chart-category-popover summary-expense-popover" id="summary-cash-popover" role="dialog" aria-label="本期現金開銷清單" hidden></div>
        <div class="chart-category-popover summary-expense-popover" id="summary-credit-card-popover" role="dialog" aria-label="本期信用卡開銷清單" hidden></div>
        <div class="chart-category-popover summary-expense-popover" id="summary-investment-popover" role="dialog" aria-label="本期投資清單" hidden></div>
      </section>
      ${savingsSummaryMarkup}
      ${analysisPage}
      <section class="expense-search-page" id="expense-search-page" aria-label="搜尋歷史開銷">
        <header class="expense-search-heading">
          <button class="expense-search-back" type="button" data-action="close-expense-search" aria-label="返回開銷紀錄">‹</button>
          <div>
            <p class="eyebrow">歷史記帳</p>
            <h1>搜尋開銷</h1>
            <p>輸入項目名稱或細項文字，找出以往記帳。</p>
          </div>
        </header>
        <section class="expense-search-results-section" aria-labelledby="expense-search-results-title">
          <p class="expense-search-results-title" id="expense-search-results-title">結果</p>
          <div class="expense-search-results" id="expense-search-results" aria-live="polite">
            <p class="expense-search-empty">輸入關鍵字開始搜尋，例如「晚餐」。</p>
          </div>
        </section>
        <form class="expense-search-form" id="expense-search-form" role="search">
          <label class="sr-only" for="expense-search-input">搜尋歷史開銷</label>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.5" /><path d="m16 16 4.2 4.2" /></svg>
          <input id="expense-search-input" type="search" name="keyword" autocomplete="off" enterkeyhint="search" placeholder="搜尋項目名稱或細項" />
          <button class="expense-search-clear" type="button" data-action="clear-expense-search" aria-label="清除搜尋關鍵字" hidden>×</button>
        </form>
      </section>
      ${advanceExpenseDialogs}
      ${financialPanel}
      <section class="quick-entry-panel" id="quick-entry-section" data-mobile-section="record">
        <div>
          <p class="eyebrow">快速記帳</p>
        </div>
        <form class="expense-form" id="expense-form">
          <label>金額
            <span class="expense-amount-control">
              <input id="expense-amount" name="amount" type="text" inputmode="numeric" pattern="[0-9+＋ ]+" placeholder="例如 39+100" aria-describedby="expense-amount-result" required autofocus />
              <button type="button" data-action="append-amount-plus" aria-label="再加一筆金額">＋</button>
            </span>
            <small class="expense-amount-result" id="expense-amount-result" aria-live="polite"></small>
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
          <section class="smart-suggestions" id="smart-suggestions" ${quickEntryTemplates.length ? '' : 'hidden'} aria-label="常用記帳紀錄">
            <div class="smart-suggestions-heading">
              <strong id="smart-suggestions-title">常用紀錄</strong>
              <small>點一下自動帶入</small>
            </div>
            <div class="smart-suggestion-list" id="smart-suggestion-list"></div>
          </section>
          <label>項目名稱
            <input id="expense-item-name" name="itemName" type="text" maxlength="100" placeholder="例如 晚餐" required />
          </label>
          <label>分類
            <select id="expense-category" name="categoryId" required>${categoryOptions}</select>
          </label>
          <label class="expense-datetime-field">日期與時間
            <span class="expense-datetime-control">
              <input id="expense-occurred-at" name="occurredAt" type="datetime-local" value="${toDateTimeLocalValue()}" required />
            </span>
          </label>
          <button class="email-button" type="submit">儲存開銷</button>
          <p class="form-status" id="expense-status" aria-live="polite"></p>
        </form>
      </section>
      <section class="history-panel" id="expense-history-section" data-mobile-section="record">
        <div class="history-heading">
          <p class="eyebrow">開銷紀錄</p>
          <button class="history-search-button" type="button" data-action="open-expense-search" aria-label="搜尋歷史開銷">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.5" /><path d="m16 16 4.2 4.2" /></svg>
            <span>搜尋</span>
          </button>
          <label class="history-limit-control">顯示
            <select id="history-display-limit" aria-label="顯示最近幾天的開銷紀錄">
              <option value="5" ${historyDisplayLimit === '5' ? 'selected' : ''}>最近 5 天</option>
              <option value="10" ${historyDisplayLimit === '10' ? 'selected' : ''}>最近 10 天</option>
              <option value="15" ${historyDisplayLimit === '15' ? 'selected' : ''}>最近 15 天</option>
              <option value="all" ${historyDisplayLimit === 'all' ? 'selected' : ''}>全部</option>
            </select>
          </label>
        </div>
        <div class="history-list">
          ${historyRows || '<p class="next-step">第一筆開銷會出現在這裡，之後可點選快速帶入。</p>'}
        </div>
      </section>
      ${expenseEditDialogs}
      <dialog class="finance-dialog expense-edit-dialog search-expense-edit-dialog" id="search-expense-edit-dialog">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">歷史開銷</p><h2>編輯開銷</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <form class="expense-edit-form" id="search-expense-edit-form" data-entry-id="">
            <label>項目名稱
              <input name="itemName" type="text" maxlength="100" required />
            </label>
            <label>金額（TWD）
              <input name="amount" type="number" min="1" step="1" inputmode="numeric" required />
            </label>
            <label>分類
              <select name="categoryId" required>${categoryOptions}</select>
            </label>
            <label>付款方式
              <select name="paymentMethod" required>
                <option value="cash">現金</option>
                <option value="credit_card">信用卡</option>
              </select>
            </label>
            <label class="edit-form-wide">日期與時間
              <input name="occurredAt" type="datetime-local" required />
            </label>
            <label class="edit-form-wide">細項
              <textarea name="itemDetail" maxlength="200" rows="4" placeholder="可逐行輸入細項、金額或計算方式"></textarea>
            </label>
            <div class="edit-form-wide expense-edit-toggle-row">
              <label class="daily-average-toggle">
                <input name="includeInDailyAverage" type="checkbox" checked />
                <span>納入日常平均開銷</span>
              </label>
              <label class="reimbursement-edit-toggle">
                <input name="isReimbursement" type="checkbox" />
                <span>收回款</span>
              </label>
            </div>
            <p class="form-status edit-form-wide" aria-live="polite"></p>
            <div class="dialog-actions edit-form-wide">
              <button class="fixed-rule-delete" id="search-expense-edit-delete" type="button" data-action="delete-expense" data-entry-id="" data-entry-name="" data-entry-amount="0">刪除</button>
              <button class="small-primary-button" type="submit">儲存變更</button>
            </div>
          </form>
        </div>
      </dialog>
      <dialog class="finance-dialog search-expense-dialog" id="search-expense-dialog">
        <div class="dialog-content">
          <div class="dialog-heading">
            <div><p class="eyebrow">歷史開銷</p><h2 id="search-expense-detail-title">開銷內容</h2></div>
            <button class="dialog-close" type="button" data-action="close-dialog" aria-label="關閉">×</button>
          </div>
          <dl class="search-expense-detail-list">
            <div><dt>金額</dt><dd id="search-expense-detail-amount"></dd></div>
            <div><dt>分類</dt><dd id="search-expense-detail-category"></dd></div>
            <div><dt>付款方式</dt><dd id="search-expense-detail-payment-method"></dd></div>
            <div><dt>日期與時間</dt><dd id="search-expense-detail-occurred-at"></dd></div>
            <div id="search-expense-detail-item-detail-row" hidden><dt>細項</dt><dd id="search-expense-detail-item-detail"></dd></div>
          </dl>
        </div>
      </dialog>
      <div class="mobile-pull-refresh" role="status" aria-live="polite">
        <span aria-hidden="true">↻</span>
        <strong>下拉更新</strong>
      </div>
      <nav class="mobile-bottom-nav" aria-label="手機版主要功能">
        <button type="button" data-mobile-nav="record" data-scroll-target="quick-entry-section" aria-current="page">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l3 3v15H6zM9 11h6M9 15h6M15 3v4h4" /></svg>
          <span>記帳</span>
        </button>
        <button type="button" data-mobile-nav="overview" data-scroll-target="period-overview-section">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9h-9zM15 3.5A8.5 8.5 0 0 1 20.5 9H15z" /></svg>
          <span>總覽</span>
        </button>
        <button type="button" data-mobile-nav="finance" data-scroll-target="financial-management-section">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h18v13H3zM3 7l3-4h12l3 4M16 13h3" /></svg>
          <span>帳務</span>
        </button>
      </nav>
    </main>`;

  const smartSuggestions = document.querySelector('#smart-suggestions');
  const smartSuggestionsTitle = document.querySelector('#smart-suggestions-title');
  const smartSuggestionList = document.querySelector('#smart-suggestion-list');
  const expenseAmountInput = document.querySelector('#expense-amount');
  const expenseAmountResult = document.querySelector('#expense-amount-result');
  const appendAmountPlusButton = document.querySelector('[data-action="append-amount-plus"]');
  const expenseOccurredAtInput = document.querySelector('#expense-occurred-at');
  let expenseOccurredAtManuallyEdited = false;
  let paymentMethodManuallyEdited = false;
  let paymentMethodWasAutoSelected = false;
  const syncExpenseOccurredAt = () => {
    if (expenseOccurredAtManuallyEdited) return;
    expenseOccurredAtInput.value = toDateTimeLocalValue();
  };
  expenseOccurredAtInput.addEventListener('input', () => {
    expenseOccurredAtManuallyEdited = true;
  });
  const applyFrequentPaymentMethod = () => {
    if (paymentMethodManuallyEdited && !paymentMethodWasAutoSelected) return;
    const wasAutoSelected = paymentMethodWasAutoSelected;
    const itemName = document.querySelector('#expense-item-name').value;
    const identifiedMerchant = identifyMerchant(itemName, merchantGroupsForAnalysis);
    const configuredMerchant = identifiedMerchant
      ? merchantGroupsForAnalysis.find((group) => group.name === identifiedMerchant.name
        && Object.prototype.hasOwnProperty.call(group, 'autoCreditCard'))
      : null;
    const inferredPaymentMethod = configuredMerchant
      ? (configuredMerchant.autoCreditCard ? 'credit_card' : 'cash')
      : inferFrequentPaymentMethod(
        itemName,
        quickEntryTemplates,
        (value) => identifyMerchant(value, merchantGroupsForAnalysis),
      );
    paymentMethodWasAutoSelected = false;
    if (!inferredPaymentMethod) {
      if (wasAutoSelected) {
        document.querySelector('input[name="paymentMethod"][value="cash"]').checked = true;
      }
      return;
    }
    const paymentMethodInput = document.querySelector(
      `input[name="paymentMethod"][value="${inferredPaymentMethod}"]`,
    );
    if (!paymentMethodInput || paymentMethodInput.checked) return;
    paymentMethodInput.checked = true;
    paymentMethodWasAutoSelected = true;
    document.querySelector('#expense-status').textContent = configuredMerchant
      ? (inferredPaymentMethod === 'credit_card'
        ? '已依店家規則選擇信用卡，仍可手動修改。'
        : '已依店家規則選擇現金，仍可手動修改。')
      : (inferredPaymentMethod === 'credit_card'
        ? '已依過往習慣選擇信用卡，仍可手動修改。'
        : '已依過往習慣選擇現金，仍可手動修改。');
  };
  const expenseItemNameInput = document.querySelector('#expense-item-name');
  expenseItemNameInput.addEventListener('input', applyFrequentPaymentMethod);
  document.querySelectorAll('input[name="paymentMethod"]').forEach((input) => {
    input.addEventListener('change', () => {
      paymentMethodManuallyEdited = true;
      paymentMethodWasAutoSelected = false;
    });
  });
  const renderSmartSuggestions = () => {
    const calculatedAmount = parseAmountExpression(expenseAmountInput.value);
    const isAddition = /[+＋]/.test(expenseAmountInput.value);
    const matchingTemplates = findExpenseTemplates(
      quickEntryTemplates,
      calculatedAmount ?? '',
      5,
    );
    expenseAmountResult.textContent = isAddition && calculatedAmount !== null
      ? `= $${formatAmount(calculatedAmount)}`
      : isAddition
        ? '請繼續輸入下一筆金額'
        : '';
    smartSuggestions.hidden = matchingTemplates.length === 0;
    smartSuggestionsTitle.textContent = calculatedAmount !== null
      ? `符合 $${formatAmount(calculatedAmount)}`
      : '常用紀錄';
    smartSuggestionList.innerHTML = matchingTemplates.map((template) => {
      const templateIndex = quickEntryTemplates.indexOf(template);
      const paymentLabel = template.paymentMethod === 'cash' ? '現金' : '信用卡';
      const usageLabel = template.usageCount > 1 ? `${template.usageCount} 次` : '最近';
      return `
        <button type="button" data-quick-template-index="${templateIndex}">
          <span>
            <strong>$${formatAmount(template.amount)}・${escapeHtml(template.itemName)}${template.itemDetail ? `・${escapeHtml(template.itemDetail)}` : ''}</strong>
            <small>${escapeHtml(categoryNames.get(template.categoryId) || '未分類')}・${paymentLabel}</small>
          </span>
          <em>${usageLabel}</em>
        </button>`;
    }).join('');
  };
  expenseAmountInput.addEventListener('input', renderSmartSuggestions);
  appendAmountPlusButton.addEventListener('click', () => {
    const currentValue = expenseAmountInput.value.trim();
    if (currentValue && !/[+＋]$/.test(currentValue)) {
      expenseAmountInput.value = `${currentValue}+`;
      expenseAmountInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expenseAmountInput.focus();
    expenseAmountInput.setSelectionRange(
      expenseAmountInput.value.length,
      expenseAmountInput.value.length,
    );
  });
  smartSuggestionList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-quick-template-index]');
    if (!button) return;
    const template = quickEntryTemplates[Number(button.dataset.quickTemplateIndex)];
    document.querySelector('#expense-amount').value = template.amount;
    document.querySelector('#expense-item-name').value = template.itemName;
    document.querySelector('#expense-category').value = template.categoryId;
    document.querySelector(`input[name="paymentMethod"][value="${template.paymentMethod}"]`).checked = true;
    paymentMethodManuallyEdited = false;
    paymentMethodWasAutoSelected = true;
    expenseOccurredAtManuallyEdited = false;
    syncExpenseOccurredAt();
    document.querySelector('#expense-status').textContent = `已帶入「${template.itemName}」，可直接儲存或修改。`;
    document.activeElement?.blur();
    renderSmartSuggestions();
  });
  renderSmartSuggestions();

  const historyDisplayLimitSelect = document.querySelector('#history-display-limit');
  const renderedHistoryRows = [...document.querySelectorAll('.day-expense-group')];
  const applyHistoryDisplayLimit = (limit) => {
    renderedHistoryRows.forEach((row, index) => {
      row.hidden = limit !== 'all' && index >= Number(limit);
    });
  };
  historyDisplayLimitSelect.addEventListener('change', () => {
    const limit = HISTORY_DISPLAY_LIMIT_OPTIONS.includes(historyDisplayLimitSelect.value)
      ? historyDisplayLimitSelect.value
      : '5';
    window.localStorage.setItem(HISTORY_DISPLAY_LIMIT_STORAGE_KEY, limit);
    applyHistoryDisplayLimit(limit);
  });

  cleanupLedgerView();
  const expenseTimeRefreshTimer = window.setInterval(
    syncExpenseOccurredAt,
    EXPENSE_TIME_REFRESH_INTERVAL,
  );
  const syncExpenseTimeWhenVisible = () => {
    if (document.visibilityState === 'visible') syncExpenseOccurredAt();
  };
  document.addEventListener('visibilitychange', syncExpenseTimeWhenVisible);
  const ledgerHome = document.querySelector('.ledger-home');
  const noteLedgerInteraction = () => {
    ledgerViewInteractionVersion += 1;
  };
  ledgerHome.addEventListener('pointerdown', noteLedgerInteraction, { once: true });
  ledgerHome.addEventListener('keydown', noteLedgerInteraction, { once: true });
  const mobileNavigationButtons = [...document.querySelectorAll('[data-mobile-nav]')];
  const setActiveMobileNavigation = (sectionName) => {
    mobileNavigationButtons.forEach((button) => {
      if (button.dataset.mobileNav === sectionName) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });
  };
  const showMobileMainSection = (sectionName, targetId) => {
    ledgerHome.dataset.mobileView = 'main';
    setActiveMobileNavigation(sectionName);
    window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };
  const showMobileFinance = () => {
    if (window.innerWidth >= 900) return;
    ledgerHome.dataset.mobileView = 'finance';
    setActiveMobileNavigation('finance');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const closeMobileFinance = () => {
    showMobileMainSection('overview', 'period-overview-section');
  };
  const summaryExpensePopovers = [
    {
      trigger: document.querySelector('.summary-cash-trigger'),
      popover: document.querySelector('#summary-cash-popover'),
      label: '現金開銷',
      totalText: cashSummaryDisplayAmount,
      items: cashSummaryItems,
    },
    {
      trigger: document.querySelector('.summary-credit-card-trigger'),
      popover: document.querySelector('#summary-credit-card-popover'),
      label: '信用卡開銷',
      totalText: `$${formatAmount(creditCardTotal)}`,
      items: creditCardSummaryItems,
    },
    {
      trigger: document.querySelector('.summary-investment-trigger'),
      popover: document.querySelector('#summary-investment-popover'),
      label: '投資',
      totalText: `$${formatAmount(investmentTotal)}`,
      items: investmentSummaryItems,
    },
  ];
  const closeSummaryExpensePopover = ({ trigger, popover }) => {
    if (!popover) return;
    popover.hidden = true;
    popover.innerHTML = '';
    trigger?.setAttribute('aria-expanded', 'false');
  };
  const summaryExpensePopoverCleanups = summaryExpensePopovers.map((config) => {
    const { trigger, popover, label, totalText, items } = config;
    if (!trigger || !popover) return () => {};
    let longPressTimer = null;
    let longPressTriggered = false;
    let pointerStart = null;
    const cancelLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      pointerStart = null;
    };
    const open = () => {
      summaryExpensePopovers.forEach(closeSummaryExpensePopover);
      popover.innerHTML = `
        <div class="chart-category-popover-heading summary-expense-popover-heading">
          <strong>${label} <span>${items.length} 筆</span></strong>
          <b>${totalText}</b>
        </div>
        <ul>${items.map((item) => `
          <li><span>${escapeHtml(item.name)}</span><b>${item.amount < 0 ? '−' : ''}$${formatAmount(Math.abs(item.amount))}</b></li>`).join('') || `<li class="chart-category-popover-empty">尚無${label}</li>`}</ul>`;
      popover.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
    };
    trigger.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancelLongPress();
      longPressTriggered = false;
      pointerStart = { x: event.clientX, y: event.clientY };
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        longPressTriggered = true;
        open();
      }, 500);
    });
    trigger.addEventListener('pointermove', (event) => {
      if (!pointerStart) return;
      if (Math.abs(event.clientX - pointerStart.x) > 10
        || Math.abs(event.clientY - pointerStart.y) > 10) {
        cancelLongPress();
      }
    });
    trigger.addEventListener('pointerup', cancelLongPress);
    trigger.addEventListener('pointercancel', cancelLongPress);
    trigger.addEventListener('pointerleave', cancelLongPress);
    trigger.addEventListener('contextmenu', (event) => event.preventDefault());
    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      if (longPressTriggered) {
        longPressTriggered = false;
        event.preventDefault();
        return;
      }
      if (!popover.hidden) {
        closeSummaryExpensePopover(config);
      } else if (window.innerWidth < 900) {
        showMobileFinance();
      } else {
        open();
      }
    });
    trigger.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (popover.hidden) open();
      else closeSummaryExpensePopover(config);
    });
    popover.addEventListener('click', (event) => event.stopPropagation());
    const dismiss = (event) => {
      if (popover.hidden || popover.contains(event.target) || trigger.contains(event.target)) return;
      closeSummaryExpensePopover(config);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') closeSummaryExpensePopover(config);
    };
    document.addEventListener('click', dismiss);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      cancelLongPress();
      closeSummaryExpensePopover(config);
      document.removeEventListener('click', dismiss);
      document.removeEventListener('keydown', closeOnEscape);
    };
  });
  const showExpenseAnalysis = () => {
    ledgerHome.dataset.mobileView = 'analysis';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const closeExpenseAnalysis = () => {
    showMobileMainSection('overview', 'period-overview-section');
  };
  const showExpenseSearch = () => {
    ledgerHome.dataset.mobileView = 'search';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.requestAnimationFrame(() => document.querySelector('#expense-search-input')?.focus());
  };
  const closeExpenseSearch = () => {
    showMobileMainSection('record', 'expense-history-section');
  };
  const chartCategoryPopover = document.querySelector('#chart-category-popover');
  let chartCategoryPopoverOpen = false;
  let chartCategoryLongPressTimer = null;
  let chartCategoryLongPressTriggered = false;
  const closeChartCategoryPopover = () => {
    if (!chartCategoryPopover) return;
    chartCategoryPopover.hidden = true;
    chartCategoryPopover.innerHTML = '';
    chartCategoryPopoverOpen = false;
    document.querySelectorAll('.chart-legend-item[aria-expanded="true"]').forEach((item) => {
      item.setAttribute('aria-expanded', 'false');
    });
  };
  const cancelChartCategoryLongPress = () => {
    if (chartCategoryLongPressTimer !== null) {
      window.clearTimeout(chartCategoryLongPressTimer);
      chartCategoryLongPressTimer = null;
    }
  };
  const openChartCategoryPopover = (item) => {
    if (!chartCategoryPopover) return;
    const category = categoryBreakdown.find(({ id }) => id === item.dataset.categoryId);
    if (!category) return;
    const entries = analysisPeriodEntries
      .filter((entry) => entry.category_id === category.id)
      .sort((left, right) => new Date(right.occurred_at) - new Date(left.occurred_at));
    chartCategoryPopover.innerHTML = `
      <div class="chart-category-popover-heading">
        <strong>${escapeHtml(category.name)} <span>${Math.round((category.amount / analysisExpenseTotal) * 100)}%</span></strong>
        <b>$${formatAmount(category.amount)}</b>
      </div>
      <ul>${entries.map((entry) => `
        <li><span>${escapeHtml(entry.item_name)}</span><b>$${formatAmount(entry.amount)}</b></li>`).join('') || '<li class="chart-category-popover-empty">尚無細項</li>'}</ul>`;
    chartCategoryPopover.hidden = false;
    chartCategoryPopoverOpen = true;
    item.setAttribute('aria-expanded', 'true');
    chartCategoryPopover.style.removeProperty('left');
    chartCategoryPopover.style.removeProperty('top');
  };
  document.querySelectorAll('.chart-legend-item').forEach((item) => {
    item.setAttribute('aria-expanded', 'false');
    item.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancelChartCategoryLongPress();
      chartCategoryLongPressTriggered = false;
      chartCategoryLongPressTimer = window.setTimeout(() => {
        chartCategoryLongPressTriggered = true;
        openChartCategoryPopover(item);
      }, 1000);
    });
    item.addEventListener('pointermove', (event) => {
      if (Math.abs(event.movementX) > 8 || Math.abs(event.movementY) > 8) {
        cancelChartCategoryLongPress();
      }
    });
    item.addEventListener('pointerup', cancelChartCategoryLongPress);
    item.addEventListener('pointercancel', cancelChartCategoryLongPress);
    item.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (chartCategoryLongPressTriggered) chartCategoryLongPressTriggered = false;
    });
    item.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      openChartCategoryPopover(item);
    });
  });
  chartCategoryPopover?.addEventListener('click', (event) => event.stopPropagation());
  const dismissChartCategoryPopover = (event) => {
    if (!chartCategoryPopoverOpen || chartCategoryPopover?.contains(event.target)) return;
    if (event.target.closest('.chart-legend-item')) return;
    closeChartCategoryPopover();
  };
  document.addEventListener('click', dismissChartCategoryPopover);
  const chartPanelAction = document.querySelector('[data-action="open-analysis"]');
  chartPanelAction?.addEventListener('click', (event) => {
    if (chartCategoryPopoverOpen) {
      closeChartCategoryPopover();
      event.stopPropagation();
      return;
    }
    showExpenseAnalysis();
  });
  chartPanelAction?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    showExpenseAnalysis();
  });
  document.querySelector('[data-action="close-analysis"]')?.addEventListener('click', closeExpenseAnalysis);
  document.querySelector('[data-action="open-expense-search"]')?.addEventListener('click', showExpenseSearch);
  document.querySelectorAll('[data-action="close-expense-search"]').forEach((button) => {
    button.addEventListener('click', closeExpenseSearch);
  });
  document.querySelector('[data-action="open-mobile-finance"]')?.addEventListener('click', showMobileFinance);
  document.querySelector('[data-action="close-mobile-finance"]')?.addEventListener('click', closeMobileFinance);
  const financePanel = document.querySelector('.finance-panel');
  installSwipeBackGesture({
    gestureTarget: financePanel,
    animatedSurface: financePanel,
    onBack: () => showMobileMainSection('overview', 'period-overview-section'),
  });
  const analysisPanel = document.querySelector('.analysis-page');
  installSwipeBackGesture({
    gestureTarget: analysisPanel,
    animatedSurface: analysisPanel,
    onBack: closeExpenseAnalysis,
  });
  const expenseSearchPanel = document.querySelector('.expense-search-page');
  installSwipeBackGesture({
    gestureTarget: expenseSearchPanel,
    animatedSurface: expenseSearchPanel,
    onBack: closeExpenseSearch,
  });
  mobileNavigationButtons.forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.mobileNav === 'finance') {
        showMobileFinance();
        return;
      }
      showMobileMainSection(button.dataset.mobileNav, button.dataset.scrollTarget);
    });
  });
  if (ledgerHome.dataset.mobileView === 'finance') setActiveMobileNavigation('finance');

  let mobileNavigationFrame = null;
  const syncMobileNavigation = () => {
    if (window.innerWidth >= 900) return;
    if (ledgerHome.dataset.mobileView === 'finance') {
      setActiveMobileNavigation('finance');
      return;
    }
    if (ledgerHome.dataset.mobileView === 'analysis') {
      setActiveMobileNavigation('overview');
      return;
    }
    if (mobileNavigationFrame !== null) return;
    mobileNavigationFrame = window.requestAnimationFrame(() => {
      mobileNavigationFrame = null;
      const referenceY = Math.min(window.innerHeight * 0.38, 300);
      const sections = [...document.querySelectorAll('[data-mobile-section]')]
        .filter((section) => section.offsetParent !== null);
      const nearestSection = sections.reduce((nearest, section) => {
        const bounds = section.getBoundingClientRect();
        const distance = referenceY < bounds.top
          ? bounds.top - referenceY
          : referenceY > bounds.bottom
            ? referenceY - bounds.bottom
            : 0;
        return !nearest || distance < nearest.distance
          ? { name: section.dataset.mobileSection, distance }
          : nearest;
      }, null);
      if (nearestSection) setActiveMobileNavigation(nearestSection.name);
    });
  };
  window.addEventListener('scroll', syncMobileNavigation, { passive: true });
  window.addEventListener('resize', syncMobileNavigation);

  const pullRefreshIndicator = document.querySelector('.mobile-pull-refresh');
  const pullRefreshText = pullRefreshIndicator.querySelector('strong');
  const pullRefreshThreshold = 72;
  let pullRefreshStartY = null;
  let pullRefreshDistance = 0;
  let pullRefreshStarted = false;
  const resetPullRefresh = () => {
    pullRefreshStartY = null;
    pullRefreshDistance = 0;
    pullRefreshIndicator.classList.remove('is-pulling', 'is-ready');
    pullRefreshIndicator.style.removeProperty('--pull-distance');
    pullRefreshText.textContent = '下拉更新';
  };
  const startPullRefresh = (event) => {
    if (
      window.innerWidth >= 900
      || window.scrollY > 0
      || event.touches.length !== 1
      || document.querySelector('dialog[open]')
    ) return;
    pullRefreshStartY = event.touches[0].clientY;
    pullRefreshDistance = 0;
  };
  const movePullRefresh = (event) => {
    if (pullRefreshStartY === null || pullRefreshStarted || event.touches.length !== 1) return;
    const rawDistance = event.touches[0].clientY - pullRefreshStartY;
    if (rawDistance <= 0) {
      resetPullRefresh();
      return;
    }
    pullRefreshDistance = Math.min(rawDistance * 0.55, 104);
    if (pullRefreshDistance > 4 && event.cancelable) event.preventDefault();
    pullRefreshIndicator.classList.add('is-pulling');
    pullRefreshIndicator.classList.toggle('is-ready', pullRefreshDistance >= pullRefreshThreshold);
    pullRefreshIndicator.style.setProperty('--pull-distance', `${pullRefreshDistance}px`);
    pullRefreshText.textContent = pullRefreshDistance >= pullRefreshThreshold
      ? '放開更新'
      : '下拉更新';
  };
  const finishPullRefresh = async () => {
    if (pullRefreshStartY === null || pullRefreshStarted) return;
    if (pullRefreshDistance < pullRefreshThreshold) {
      resetPullRefresh();
      return;
    }
    pullRefreshStarted = true;
    pullRefreshIndicator.classList.remove('is-pulling', 'is-ready');
    pullRefreshIndicator.classList.add('is-refreshing');
    pullRefreshIndicator.style.removeProperty('--pull-distance');
    pullRefreshText.textContent = '正在更新最新資料…';
    try {
      await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
    } catch (error) {
      window.alert(`更新失敗：${error.message}`);
    } finally {
      // renderLedger replaces the view (and its indicator), so clear the
      // gesture state explicitly for both the success and failure paths.
      pullRefreshStarted = false;
      pullRefreshIndicator.classList.remove('is-refreshing');
      resetPullRefresh();
    }
  };
  const cancelPullRefresh = () => {
    if (!pullRefreshStarted) resetPullRefresh();
  };
  document.addEventListener('touchstart', startPullRefresh, { passive: true });
  document.addEventListener('touchmove', movePullRefresh, { passive: false });
  document.addEventListener('touchend', finishPullRefresh, { passive: true });
  document.addEventListener('touchcancel', cancelPullRefresh, { passive: true });
  cleanupLedgerView = () => {
    setModalBackgroundLocked(false, { force: true });
    window.removeEventListener('scroll', syncMobileNavigation);
    window.removeEventListener('resize', syncMobileNavigation);
    document.removeEventListener('touchstart', startPullRefresh);
    document.removeEventListener('touchmove', movePullRefresh);
    document.removeEventListener('touchend', finishPullRefresh);
    document.removeEventListener('touchcancel', cancelPullRefresh);
    document.removeEventListener('visibilitychange', syncExpenseTimeWhenVisible);
    window.clearInterval(expenseTimeRefreshTimer);
    cancelChartCategoryLongPress();
    closeChartCategoryPopover();
    document.removeEventListener('click', dismissChartCategoryPopover);
    summaryExpensePopoverCleanups.forEach((cleanup) => cleanup());
    if (mobileNavigationFrame !== null) window.cancelAnimationFrame(mobileNavigationFrame);
    mobileNavigationFrame = null;
  };
  syncMobileNavigation();

  document.querySelector('#sign-out').addEventListener('click', () => {
    window.localStorage.removeItem('daily-ledger-session');
    window.localStorage.removeItem(ACTIVE_TRAVEL_STORAGE_KEY);
    setTravelBrowserTheme(false);
    clearCachedLedgerView();
    renderSignIn();
  });

  if (financialOverview) {
    const previousPeriodButton = document.querySelector('[data-period-direction="previous"]');
    const nextPeriodButton = document.querySelector('[data-period-direction="next"]');
    previousPeriodButton.addEventListener('click', async () => {
      previousPeriodButton.disabled = true;
      await renderLedger(ledger, user, expenseAdapter, previousStartsOn);
    });
    nextPeriodButton.addEventListener('click', async () => {
      if (!canGoNext) return;
      nextPeriodButton.disabled = true;
      await renderLedger(ledger, user, expenseAdapter, nextStartsOn);
    });
    document.querySelector('[data-analysis-period-direction="previous"]')?.addEventListener('click', async (event) => {
      event.currentTarget.disabled = true;
      await renderLedger(ledger, user, expenseAdapter, previousStartsOn);
    });
    document.querySelector('[data-analysis-period-direction="next"]')?.addEventListener('click', async (event) => {
      if (!canGoNext) return;
      event.currentTarget.disabled = true;
      await renderLedger(ledger, user, expenseAdapter, nextStartsOn);
    });
  }

  document.querySelector('#expense-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    const status = document.querySelector('#expense-status');
    const itemName = formData.get('itemName').trim();
    const amount = parseAmountExpression(formData.get('amount'));
    const isReimbursement = formData.get('isReimbursement') === 'on';

    if (!itemName || !Number.isInteger(amount) || amount <= 0) {
      status.textContent = '請填寫正確的整數金額與項目名稱。';
      return;
    }
    if (isReimbursement && expenseAdapter.expenseReimbursementSupported === false) {
      status.textContent = '收回款功能尚未升級，請先執行 supabase-0014-expense-reimbursements.sql。';
      return;
    }

    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      const createdEntry = await expenseAdapter.createExpenseEntry({
        ledgerId: ledger.id,
        categoryId: formData.get('categoryId'),
        itemName,
        itemDetail: '',
        isReimbursement,
        amount,
        paymentMethod: formData.get('paymentMethod'),
        occurredAt: new Date(formData.get('occurredAt')).toISOString(),
      });
      showExpenseSavedToast({ itemName, amount, isReimbursement });
      const optimisticViewData = appendOptimisticExpenseToViewData(activeLedgerViewData, createdEntry);
      if (optimisticViewData) {
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn, {
          viewData: optimisticViewData,
        });
      } else {
        button.disabled = false;
        form.reset();
      }
      void renderLedger(ledger, user, expenseAdapter, activeStartsOn).catch((error) => {
        const refreshStatus = document.querySelector('#expense-status');
        if (refreshStatus) refreshStatus.textContent = `已記錄；同步最新資料時遇到問題：${error.message}`;
      });
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  });

  const openDialog = (dialogId) => {
    const dialog = document.getElementById(dialogId);
    if (dialog && !dialog.open) {
      setModalBackgroundLocked(true);
      dialog.showModal();
    }
  };

  const expenseSearchForm = document.querySelector('#expense-search-form');
  const expenseSearchInput = document.querySelector('#expense-search-input');
  const expenseSearchResults = document.querySelector('#expense-search-results');
  const expenseSearchResultsTitle = document.querySelector('#expense-search-results-title');
  const expenseSearchClearButton = document.querySelector('[data-action="clear-expense-search"]');
  const searchExpenseDetailTitle = document.querySelector('#search-expense-detail-title');
  const searchExpenseDetailAmount = document.querySelector('#search-expense-detail-amount');
  const searchExpenseDetailCategory = document.querySelector('#search-expense-detail-category');
  const searchExpenseDetailPaymentMethod = document.querySelector('#search-expense-detail-payment-method');
  const searchExpenseDetailOccurredAt = document.querySelector('#search-expense-detail-occurred-at');
  const searchExpenseDetailItemDetail = document.querySelector('#search-expense-detail-item-detail');
  const searchExpenseDetailItemDetailRow = document.querySelector('#search-expense-detail-item-detail-row');
  const searchExpenseEditForm = document.querySelector('#search-expense-edit-form');
  const searchExpenseEditDeleteButton = document.querySelector('#search-expense-edit-delete');
  let expenseSearchRequestVersion = 0;
  let expenseSearchInputTimer = null;
  let matchingSearchEntries = [];

  const searchEntriesFromLoadedHistory = (keyword) => {
    const normalizedKeyword = keyword.toLocaleLowerCase('zh-TW');
    return entries.filter((entry) => [entry.item_name, entry.item_detail]
      .some((value) => String(value ?? '').toLocaleLowerCase('zh-TW').includes(normalizedKeyword)));
  };
  const newestFirstSearchEntries = (searchEntries) => [...searchEntries].sort(
    (left, right) => new Date(right.occurred_at) - new Date(left.occurred_at),
  );
  const renderExpenseSearchResults = (searchEntries, keyword, { offlineFallback = false } = {}) => {
    matchingSearchEntries = newestFirstSearchEntries(searchEntries);
    expenseSearchResultsTitle.textContent = matchingSearchEntries.length
      ? `結果・${matchingSearchEntries.length} 筆`
      : '結果';
    if (!matchingSearchEntries.length) {
      expenseSearchResults.innerHTML = `<p class="expense-search-empty">找不到包含「${escapeHtml(keyword)}」的開銷。</p>`;
      return;
    }
    const offlineNote = offlineFallback
      ? '<p class="expense-search-offline-note">目前離線，顯示已載入的歷史結果。</p>'
      : '';
    expenseSearchResults.innerHTML = `${offlineNote}${matchingSearchEntries.map((entry, index) => {
      const categoryName = categoryNames.get(entry.category_id) || '未分類';
      const paymentMethod = formatEntryPaymentMethod(entry);
      return `
        <button class="expense-search-result" type="button" data-search-result-index="${index}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l3 3v15H6zM15 3v4h4M9 12h6M9 16h6" /></svg>
          <span>
            <strong>${escapeHtml(entry.item_name)}</strong>
            <small>${escapeHtml(formatEntryDate(entry.occurred_at))}・${formatEntryAmount(entry)}・${escapeHtml(categoryName)}・${escapeHtml(paymentMethod)}</small>
          </span>
          <b aria-hidden="true">›</b>
        </button>`;
    }).join('')}`;
  };
  const resetExpenseSearchResults = () => {
    matchingSearchEntries = [];
    expenseSearchResultsTitle.textContent = '結果';
    expenseSearchResults.innerHTML = '<p class="expense-search-empty">輸入關鍵字開始搜尋，例如「晚餐」。</p>';
  };
  const runExpenseSearch = async () => {
    const keyword = expenseSearchInput.value.trim();
    expenseSearchClearButton.hidden = !keyword;
    const requestVersion = ++expenseSearchRequestVersion;
    if (!keyword) {
      resetExpenseSearchResults();
      return;
    }
    expenseSearchResultsTitle.textContent = '結果';
    expenseSearchResults.innerHTML = `<p class="expense-search-empty">正在搜尋「${escapeHtml(keyword)}」…</p>`;
    try {
      const searchEntries = await expenseAdapter.searchExpenseEntries({
        ledgerId: ledger.id,
        keyword,
        limit: 1000,
      });
      if (requestVersion !== expenseSearchRequestVersion) return;
      renderExpenseSearchResults(searchEntries, keyword);
    } catch (error) {
      if (requestVersion !== expenseSearchRequestVersion) return;
      renderExpenseSearchResults(searchEntriesFromLoadedHistory(keyword), keyword, { offlineFallback: true });
    }
  };
  const openSearchExpenseDetail = (entry) => {
    if (!entry) return;
    if (!entry.is_fixed) {
      // The regular history dialog is hidden in mobile search view.
      const editFields = searchExpenseEditForm?.elements;
      if (editFields) {
        searchExpenseEditForm.dataset.entryId = entry.id;
        editFields.itemName.value = entry.item_name ?? '';
        editFields.amount.value = entry.amount ?? '';
        editFields.categoryId.value = entry.category_id ?? '';
        editFields.paymentMethod.value = entry.payment_method ?? 'cash';
        editFields.occurredAt.value = toDateTimeLocalValue(new Date(entry.occurred_at));
        editFields.itemDetail.value = entry.item_detail ?? '';
        if (editFields.includeInDailyAverage) editFields.includeInDailyAverage.checked = entry.include_in_daily_average !== false;
        if (editFields.isReimbursement) editFields.isReimbursement.checked = entry.is_reimbursement === true;
        searchExpenseEditForm.querySelector('.form-status').textContent = '';
        searchExpenseEditDeleteButton.dataset.entryId = entry.id;
        searchExpenseEditDeleteButton.dataset.entryName = entry.item_name ?? '';
        searchExpenseEditDeleteButton.dataset.entryAmount = entry.amount ?? 0;
        openDialog('search-expense-edit-dialog');
        return;
      }
    }
    const categoryName = categoryNames.get(entry.category_id) || '未分類';
    const itemDetail = String(entry.item_detail ?? '').trim();
    searchExpenseDetailTitle.textContent = entry.item_name;
    searchExpenseDetailAmount.textContent = formatEntryAmount(entry);
    searchExpenseDetailCategory.textContent = categoryName;
    searchExpenseDetailPaymentMethod.textContent = formatEntryPaymentMethod(entry);
    searchExpenseDetailOccurredAt.textContent = `${formatEntryDate(entry.occurred_at)} ${formatEntryTime(entry.occurred_at)}`;
    searchExpenseDetailItemDetail.textContent = itemDetail;
    searchExpenseDetailItemDetailRow.hidden = !itemDetail;
    openDialog('search-expense-dialog');
  };
  expenseSearchForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (expenseSearchInputTimer !== null) window.clearTimeout(expenseSearchInputTimer);
    runExpenseSearch();
  });
  expenseSearchInput?.addEventListener('input', () => {
    if (expenseSearchInputTimer !== null) window.clearTimeout(expenseSearchInputTimer);
    expenseSearchClearButton.hidden = !expenseSearchInput.value.trim();
    expenseSearchInputTimer = window.setTimeout(runExpenseSearch, 180);
  });
  expenseSearchClearButton?.addEventListener('click', () => {
    if (expenseSearchInputTimer !== null) window.clearTimeout(expenseSearchInputTimer);
    expenseSearchInput.value = '';
    expenseSearchClearButton.hidden = true;
    expenseSearchRequestVersion += 1;
    resetExpenseSearchResults();
    expenseSearchInput.focus();
  });
  if (existingExpenseSearchKeyword && ledgerHome.dataset.mobileView === 'search') {
    expenseSearchInput.value = existingExpenseSearchKeyword;
    expenseSearchClearButton.hidden = false;
    runExpenseSearch();
  }
  expenseSearchResults?.addEventListener('click', (event) => {
    const resultButton = event.target.closest('[data-search-result-index]');
    if (!resultButton) return;
    openSearchExpenseDetail(matchingSearchEntries[Number(resultButton.dataset.searchResultIndex)]);
  });

  const switchDialog = (parentDialog, dialogId) => {
    if (!parentDialog?.open) {
      openDialog(dialogId);
      return;
    }

    parentDialog.addEventListener('close', () => {
      window.requestAnimationFrame(() => openDialog(dialogId));
    }, { once: true });
    parentDialog.close();
  };

  document.querySelectorAll('[data-action="open-advance-dialog"]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const parentDialog = button.closest('dialog');
      switchDialog(parentDialog, button.dataset.dialogId);
    });
  });

  document.querySelectorAll('.advance-create-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const amount = Number(formData.get('amount'));
      const debtorName = formData.get('debtorName').trim();
      const availableAmount = Number(form.dataset.availableAmount);
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      if (!debtorName || !Number.isInteger(amount) || amount <= 0 || amount > availableAmount) {
        status.textContent = `請輸入 1 至 ${formatAmount(availableAmount)} 元的代墊金額。`;
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存代墊…';
      try {
        await expenseAdapter.createExpenseAdvance({
          ledgerId: ledger.id,
          expenseEntryId: form.dataset.entryId,
          debtorName,
          amount,
          expectedOn: formData.get('expectedOn') || null,
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('.advance-edit-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const amount = Number(formData.get('amount'));
      const debtorName = formData.get('debtorName').trim();
      const minimumAmount = Number(form.dataset.minimumAmount);
      const maximumAmount = Number(form.dataset.maximumAmount);
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      if (!debtorName || !Number.isInteger(amount) || amount < minimumAmount || amount > maximumAmount) {
        status.textContent = `請輸入 ${formatAmount(minimumAmount)} 至 ${formatAmount(maximumAmount)} 元的代墊金額。`;
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存變更…';
      try {
        await expenseAdapter.updateExpenseAdvance({
          ledgerId: ledger.id,
          advanceId: form.dataset.advanceId,
          debtorName,
          amount,
          expectedOn: formData.get('expectedOn') || null,
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('.advance-repayment-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const amount = Number(formData.get('amount'));
      const outstandingAmount = Number(form.dataset.outstandingAmount);
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      if (!Number.isInteger(amount) || amount <= 0 || amount > outstandingAmount) {
        status.textContent = `請輸入 1 至 ${formatAmount(outstandingAmount)} 元的收回金額。`;
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存收回紀錄…';
      try {
        await expenseAdapter.createAdvanceRepayment({
          ledgerId: ledger.id,
          advanceId: form.dataset.advanceId,
          amount,
          receiptMethod: formData.get('receiptMethod'),
          receivedAt: new Date(formData.get('receivedAt')).toISOString(),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelector('[data-action="open-ledger-settings"]')?.addEventListener('click', () => {
    const userMenu = document.querySelector('.user-menu');
    if (userMenu) userMenu.open = false;
    openDialog('ledger-settings-dialog');
  });
  document.querySelector('[data-action="open-travel-manager"]')?.addEventListener('click', async () => {
    document.querySelector('#ledger-settings-dialog')?.close();
    setModalBackgroundLocked(false, { force: true });
    await openTravelManager({
      app, ledger, adapter: expenseAdapter,
      onEnter: (tripId) => enterTravelMode(ledger, user, expenseAdapter, tripId),
      onModalChange: setModalBackgroundLocked,
    });
  });

  document.querySelector('#cycle-settings-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const cycleStartDay = Number(new FormData(form).get('cycleStartDay'));
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.form-status');
    if (!Number.isInteger(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28) {
      status.textContent = '請輸入 1 到 28 之間的日期。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      const previousCycleStartDay = financialOverview.settings.cycle_start_day;
      const settings = await expenseAdapter.updateFinancialSettings({
        ledgerId: ledger.id,
        cycleStartDay,
        defaultSalaryAmount: financialOverview.settings.default_salary_amount,
      });
      financialOverview.settings = settings;
      const shouldRebaseCurrentPeriod = financialOverview.isCurrentPeriod
        && cycleStartDay !== previousCycleStartDay;
      if (shouldRebaseCurrentPeriod) {
        const nextPeriod = currentAccountingPeriod(new Date(), cycleStartDay);
        const nextStartsOn = taiwanDateISO(nextPeriod.start);
        const nextEndsOn = taiwanDateISO(new Date(nextPeriod.end.getTime() - 86_400_000));
        if (nextStartsOn !== financialOverview.period.starts_on) {
          await expenseAdapter.updateAccountingPeriod({
            ledgerId: ledger.id,
            startsOn: nextStartsOn,
            endsOn: nextEndsOn,
            salaryAmount: financialOverview.period.salary_amount,
            previousCardBillAmount: financialOverview.period.previous_card_bill_amount,
            previousCardInvestmentAmount: financialOverview.cardInvestmentSupported
              ? financialOverview.period.previous_card_investment_amount ?? 0
              : undefined,
            previousCardBillZeroConfirmed: financialOverview.period.previous_card_bill_zero_confirmed,
          });
          await expenseAdapter.reassignFixedExpensePeriod({
            ledgerId: ledger.id,
            fromStartsOn: financialOverview.period.starts_on,
            toStartsOn: nextStartsOn,
            toEndsOn: nextEndsOn,
          });
          await expenseAdapter.deleteAccountingPeriod({
            ledgerId: ledger.id,
            startsOn: financialOverview.period.starts_on,
          });
        }
        await renderLedger(ledger, user, expenseAdapter, nextStartsOn);
        return;
      }
      saveCachedLedgerView({
        ledger,
        user,
        selectedStartsOn: activeStartsOn,
        viewData: resolvedViewData,
      });
      status.textContent = `已設定每月 ${cycleStartDay} 日開始；既有週期不變。`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#annual-forecast-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const annualCycleStartMonth = Number(formData.get('annualCycleStartMonth'));
    const expectedBonusAmount = parseSignedAmountExpression(
      formData.get('expectedBonusAmount'),
      { allowZero: true },
    );
    const expectedDividendAmount = parseSignedAmountExpression(
      formData.get('expectedDividendAmount'),
      { allowZero: true },
    );
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.form-status');
    if (!Number.isInteger(annualCycleStartMonth)
      || annualCycleStartMonth < 1
      || annualCycleStartMonth > 12) {
      status.textContent = '請選擇年度開始月份。';
      return;
    }
    if (expectedBonusAmount === null || expectedBonusAmount < 0
      || expectedDividendAmount === null || expectedDividendAmount < 0) {
      status.textContent = '請輸入 0 或正整數，也可使用加減算式。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      await expenseAdapter.updateFinancialSettings({
        ledgerId: ledger.id,
        annualCycleStartMonth,
        annualExpectedBonusAmount: expectedBonusAmount,
        annualExpectedDividendAmount: expectedDividendAmount,
      });
      await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  });

  document.querySelector('#category-create-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const categoryName = new FormData(form).get('categoryName').trim();
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.form-status');
    if (!categoryName) {
      status.textContent = '請輸入分類名稱。';
      return;
    }
    if (ledger.categories.some((category) => category.name.localeCompare(
      categoryName,
      'zh-TW',
      { sensitivity: 'base' },
    ) === 0)) {
      status.textContent = '這個分類名稱已經存在。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在新增…';
    try {
      const category = await expenseAdapter.createCategory({
        ledgerId: ledger.id,
        name: categoryName,
      });
      ledger.categories.push(category);
      await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  });

  document.querySelectorAll('.category-settings-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const category = ledger.categories.find((item) => item.id === form.dataset.categoryId);
      const categoryName = new FormData(form).get('categoryName').trim();
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      if (!categoryName) {
        status.textContent = '請輸入分類名稱。';
        return;
      }
      if (ledger.categories.some((item) => item.id !== category.id && item.name.localeCompare(
        categoryName,
        'zh-TW',
        { sensitivity: 'base' },
      ) === 0)) {
        status.textContent = '這個分類名稱已經存在。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存…';
      try {
        const updatedCategory = await expenseAdapter.updateCategory({
          ledgerId: ledger.id,
          categoryId: category.id,
          name: categoryName,
          retiredAt: category.retiredAt,
        });
        Object.assign(category, updatedCategory);
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-action="delete-category"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const category = ledger.categories.find((item) => item.id === button.dataset.categoryId);
      if (!category || category.isDefault) return;
      const form = button.closest('.category-settings-form');
      const status = form.querySelector('.form-status');
      if (!window.confirm(`確定刪除「${category.name}」？記帳紀錄不會一併刪除。`)) return;
      button.disabled = true;
      status.textContent = '正在刪除…';
      try {
        await expenseAdapter.deleteCategory({
          ledgerId: ledger.id,
          categoryId: category.id,
        });
        ledger.categories = ledger.categories.filter((item) => item.id !== category.id);
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        if (error.code === 'CATEGORY_IN_USE') {
          form.querySelector('.category-delete-replacement').hidden = false;
        }
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-action="delete-category-with-replacement"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const form = button.closest('.category-settings-form');
      const category = ledger.categories.find((item) => item.id === form.dataset.categoryId);
      const status = form.querySelector('.form-status');
      const replacementCategoryId = form.querySelector('.category-delete-replacement select').value;
      const replacement = ledger.categories.find((item) => item.id === replacementCategoryId && !item.retiredAt);
      if (!category || category.isDefault || !replacement || replacement.id === category.id) {
        status.textContent = '請先選擇其他仍在使用的分類。';
        return;
      }
      if (!window.confirm(`將「${category.name}」的記帳與固定開銷改歸「${replacement.name}」，並永久刪除「${category.name}」？`)) return;
      button.disabled = true;
      status.textContent = '正在移轉並刪除…';
      try {
        await expenseAdapter.deleteCategory({
          ledgerId: ledger.id,
          categoryId: category.id,
          replacementCategoryId,
        });
        ledger.categories = ledger.categories.filter((item) => item.id !== category.id);
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelector('#category-analysis-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const selectedIds = new Set(Array.from(form.elements.pleasureCategories.selectedOptions).map((option) => option.value));
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      button.disabled = true;
      status.textContent = '正在儲存…';
      try {
        await Promise.all(ledger.categories
          .filter((category) => !category.retiredAt)
          .map(async (category) => {
            const updatedCategory = await expenseAdapter.updateCategory({
              ledgerId: ledger.id,
              categoryId: category.id,
              name: category.name,
              retiredAt: category.retiredAt,
              analysisNature: selectedIds.has(category.id) ? 'pleasure' : 'maintenance',
            });
            Object.assign(category, updatedCategory);
          }));
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
  });

  const merchantAliasesFrom = (formData) => String(formData.get('aliases') ?? '')
    .split(/[\n,，]+/)
    .map((alias) => alias.trim())
    .filter(Boolean);
  const saveMerchantSettingsForm = async (form, groupId = null) => {
    const formData = new FormData(form);
    const name = formData.get('merchantName').trim();
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.form-status');
    if (!name) {
      status.textContent = '請輸入店家名稱。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在儲存…';
    try {
      await expenseAdapter.saveMerchantGroup({
        ledgerId: ledger.id,
        groupId,
        name,
        groupType: formData.get('merchantType'),
        autoCreditCard: formData.get('autoCreditCard') === 'on',
        aliases: merchantAliasesFrom(formData),
      });
      await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  };
  document.querySelectorAll('.merchant-settings-form').forEach((form) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      saveMerchantSettingsForm(form, form.dataset.merchantGroupId);
    });
  });
  document.querySelector('#merchant-create-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    saveMerchantSettingsForm(event.currentTarget);
  });
  document.querySelectorAll('[data-action="retire-merchant-group"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const form = button.closest('.merchant-settings-form');
      const name = form.elements.merchantName.value;
      if (!window.confirm(`停用「${name}」的分析規則？原始記帳內容不會被修改。`)) return;
      button.disabled = true;
      try {
        await expenseAdapter.retireMerchantGroup({
          ledgerId: ledger.id,
          groupId: form.dataset.merchantGroupId,
          retiredAt: new Date().toISOString(),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        form.querySelector('.form-status').textContent = error.message;
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-action="open-expense-edit"]').forEach((button) => {
    button.addEventListener('click', () => openDialog(button.dataset.dialogId));
  });
  document.querySelectorAll('[data-action="close-dialog"]').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog').close());
  });
  document.querySelectorAll('.finance-dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => setModalBackgroundLocked(false));
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    installSwipeBackGesture({
      gestureTarget: dialog,
      animatedSurface: dialog,
      onBack: () => dialog.close(),
    });
  });

  document.querySelectorAll('.expense-edit-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('.form-status');
      const itemName = formData.get('itemName').trim();
      const amount = Number(formData.get('amount'));
      if (!itemName || !Number.isInteger(amount) || amount <= 0) {
        status.textContent = '請填寫正確的整數金額與項目名稱。';
        return;
      }
      if (form.elements.isReimbursement?.checked === true
        && expenseAdapter.expenseReimbursementSupported === false) {
        status.textContent = '收回款功能尚未升級，請先執行 supabase-0014-expense-reimbursements.sql。';
        return;
      }

      button.disabled = true;
      status.textContent = '正在儲存…';
      try {
        await expenseAdapter.updateExpenseEntry({
          ledgerId: ledger.id,
          entryId: form.dataset.entryId,
          categoryId: formData.get('categoryId'),
          itemName,
          itemDetail: String(formData.get('itemDetail') ?? '').trim(),
          includeInDailyAverage: form.elements.includeInDailyAverage?.checked !== false,
          isReimbursement: form.elements.isReimbursement?.checked === true,
          amount,
          paymentMethod: formData.get('paymentMethod'),
          occurredAt: new Date(formData.get('occurredAt')).toISOString(),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  if (financialOverview && !isHistoricalPeriod) {
    document.querySelectorAll('[data-action="open-income-dialog"]').forEach((button) => {
      button.addEventListener('click', () => openDialog('income-dialog'));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openDialog('income-dialog');
      });
    });
    document.querySelector('[data-action="open-fixed-rule-dialog"]').addEventListener('click', () => {
      openDialog('fixed-rule-dialog');
    });
    document.querySelectorAll('[data-action="open-fixed-expense"]').forEach((button) => {
      button.addEventListener('click', () => openDialog(button.dataset.dialogId));
    });

    const syncFixedRecurrenceFields = (form) => {
      const recurrenceType = form.elements.recurrenceType?.value ?? 'monthly';
      const annualMonthField = form.querySelector('[data-annual-month]');
      const scheduledMonth = form.elements.scheduledMonth;
      const isYearly = recurrenceType === 'yearly';
      if (annualMonthField) annualMonthField.hidden = !isYearly;
      if (scheduledMonth) scheduledMonth.disabled = !isYearly;
    };
    document.querySelectorAll('#fixed-rule-form, .fixed-edit-form').forEach((form) => {
      syncFixedRecurrenceFields(form);
      form.elements.recurrenceType?.addEventListener('change', () => {
        syncFixedRecurrenceFields(form);
      });
    });

    const fixedRuleList = document.querySelector('.fixed-overview-list[data-reorderable="true"]');
    if (fixedRuleList) {
      const fixedOrderStatus = document.querySelector('#fixed-order-status');
      const orderedRuleIds = () => Array.from(
        fixedRuleList.querySelectorAll('.fixed-rule-sortable[data-rule-id]'),
        (row) => row.dataset.ruleId,
      );
      fixedRuleList.addEventListener('selectstart', (event) => {
        if (event.target.closest('.fixed-rule-sortable')) event.preventDefault();
      });
      fixedRuleList.addEventListener('contextmenu', (event) => {
        if (event.target.closest('[data-action="drag-fixed-expense"]')) event.preventDefault();
      });
      fixedRuleList.addEventListener('dragstart', (event) => {
        if (event.target.closest('.fixed-rule-sortable')) event.preventDefault();
      });
      document.querySelectorAll('.fixed-rule-sortable[data-rule-id]').forEach((draggedRow) => {
        let startY = null;
        let isDragging = false;
        let suppressClick = false;
        let originalOrder = [];
        let activeInput = null;
        let longPressTimer = null;
        let touchDragArmed = false;

        const clearLongPressTimer = () => {
          if (longPressTimer !== null) window.clearTimeout(longPressTimer);
          longPressTimer = null;
          touchDragArmed = false;
        };

        const finishDraggingState = () => {
          draggedRow.classList.remove('is-dragging');
          document.documentElement.classList.remove('is-reordering-fixed-expense');
        };

        const restoreOriginalOrder = () => {
          originalOrder.forEach((ruleId) => {
            const row = fixedRuleList.querySelector(`[data-rule-id="${CSS.escape(ruleId)}"]`);
            if (row) fixedRuleList.append(row);
          });
        };

        const beginInteraction = (clientY, inputType) => {
          startY = clientY;
          isDragging = false;
          suppressClick = false;
          activeInput = inputType;
          originalOrder = orderedRuleIds();
        };

        const moveRow = (clientY, moveEvent) => {
          if (startY === null) return;
          const verticalDistance = clientY - startY;
          if (!isDragging && Math.abs(verticalDistance) < 8) return;
          if (!isDragging) {
            isDragging = true;
            suppressClick = true;
            document.getSelection()?.removeAllRanges();
            document.documentElement.classList.add('is-reordering-fixed-expense');
            draggedRow.classList.add('is-dragging');
          }
          const siblings = Array.from(
            fixedRuleList.querySelectorAll('.fixed-rule-sortable'),
          ).filter((row) => row !== draggedRow);
          const nextRow = siblings.find((row) => {
            const bounds = row.getBoundingClientRect();
            return clientY < bounds.top + (bounds.height / 2);
          });
          fixedRuleList.insertBefore(draggedRow, nextRow ?? null);
          if (moveEvent.cancelable) moveEvent.preventDefault();
        };

        const finishReorder = async () => {
          clearLongPressTimer();
          const didReorder = isDragging;
          startY = null;
          activeInput = null;
          isDragging = false;
          finishDraggingState();
          if (!didReorder) return;
          const updatedOrder = orderedRuleIds();
          if (updatedOrder.every((id, index) => id === originalOrder[index])) return;

          fixedOrderStatus.textContent = '正在儲存排列…';
          try {
            await expenseAdapter.reorderFixedExpenseRules({
              ledgerId: ledger.id,
              ruleIds: updatedOrder,
            });
            await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
          } catch (error) {
            fixedOrderStatus.textContent = error.message;
            await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
          }
        };

        const cancelReorder = () => {
          clearLongPressTimer();
          const didReorder = isDragging;
          startY = null;
          activeInput = null;
          isDragging = false;
          finishDraggingState();
          if (didReorder) restoreOriginalOrder();
        };

        draggedRow.addEventListener('pointerdown', (event) => {
          if (event.pointerType !== 'mouse' || event.button !== 0) return;
          beginInteraction(event.clientY, 'mouse');
          document.addEventListener('mousemove', onMouseMove, { passive: false });
          document.addEventListener('mouseup', onMouseUp, { once: true });
        });

        const onMouseMove = (event) => {
          if (activeInput !== 'mouse') return;
          moveRow(event.clientY, event);
        };
        const onMouseUp = () => {
          if (activeInput !== 'mouse') return;
          document.removeEventListener('mousemove', onMouseMove);
          finishReorder();
        };

        draggedRow.addEventListener('touchstart', (event) => {
          if (event.touches.length !== 1) return;
          beginInteraction(event.touches[0].clientY, 'touch');
          longPressTimer = window.setTimeout(() => {
            if (activeInput === 'touch' && startY !== null) touchDragArmed = true;
          }, 1000);
        }, { passive: true });
        draggedRow.addEventListener('touchmove', (event) => {
          if (activeInput !== 'touch' || event.touches.length !== 1) return;
          if (!touchDragArmed) {
            if (Math.abs(event.touches[0].clientY - startY) >= 8) cancelReorder();
            return;
          }
          moveRow(event.touches[0].clientY, event);
        }, { passive: false });
        draggedRow.addEventListener('touchend', () => {
          if (activeInput === 'touch') finishReorder();
        }, { passive: true });
        draggedRow.addEventListener('touchcancel', () => {
          if (activeInput === 'touch') cancelReorder();
        }, { passive: true });

        draggedRow.addEventListener('click', (event) => {
          if (!suppressClick) return;
          event.preventDefault();
          event.stopPropagation();
          suppressClick = false;
        }, true);
      });
    }

    document.querySelector('#period-finance-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = document.querySelector('#period-finance-status');
      const billValue = String(formData.get('previousCardBillAmount') ?? '').trim();
      const parsedBillValue = billValue === ''
        ? 0
        : parseSignedAmountExpression(billValue, { allowZero: true });
      const billInvestmentValue = String(formData.get('previousCardInvestmentAmount') ?? '').trim();
      const parsedBillInvestment = billInvestmentValue === ''
        ? 0
        : parseSignedAmountExpression(billInvestmentValue, { allowZero: true });
      const limitValue = String(formData.get('livingExpenseLimitAmount') ?? '').trim();
      const parsedLivingExpenseLimit = limitValue === ''
        ? null
        : parseSignedAmountExpression(limitValue, { allowZero: true });
      const updatedSalaryAmount = parseSignedAmountExpression(formData.get('salaryAmount'), { allowZero: true });
      if (
        parsedBillValue === null
        || parsedBillValue < 0
        || updatedSalaryAmount === null
        || (limitValue !== '' && (parsedLivingExpenseLimit === null || parsedLivingExpenseLimit < 0))
      ) {
        status.textContent = '請輸入有效的數字或加減算式；生活開銷上限不可為負數。';
        return;
      }
      if (financialOverview.cardInvestmentSupported
        && (parsedBillInvestment === null || parsedBillInvestment < 0 || parsedBillInvestment > parsedBillValue)) {
        status.textContent = '帳單中的投資金額須介於 0 元與信用卡帳單總額之間。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存…';
      try {
        await Promise.all([
          expenseAdapter.updateAccountingPeriod({
            ledgerId: ledger.id,
            startsOn: financialOverview.period.starts_on,
            endsOn: financialOverview.period.ends_on,
            salaryAmount: updatedSalaryAmount,
            previousCardBillAmount: parsedBillValue === 0 ? null : parsedBillValue,
            previousCardInvestmentAmount: financialOverview.cardInvestmentSupported
              ? parsedBillInvestment
              : undefined,
            previousCardBillZeroConfirmed: parsedBillValue === 0,
            livingExpenseLimitAmount: parsedLivingExpenseLimit,
          }),
          expenseAdapter.updateFinancialSettings({
            ledgerId: ledger.id,
            cycleStartDay: financialOverview.settings.cycle_start_day,
            defaultSalaryAmount: updatedSalaryAmount,
          }),
        ]);
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });

    document.querySelector('#other-income-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = document.querySelector('#other-income-status');
      const amount = parseSignedAmountExpression(formData.get('amount'));
      if (amount === null) {
        status.textContent = '請輸入有效的數字或加減算式。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在新增…';
      try {
        await expenseAdapter.createOtherIncomeEntry({
          ledgerId: ledger.id,
          name: formData.get('name').trim(),
          amount,
          receivedAt: receivedAtForAccountingPeriod({
            now: new Date(),
            startsOn: financialOverview.period.starts_on,
            endsOn: financialOverview.period.ends_on,
          }),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });

    document.querySelector('#fixed-rule-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = document.querySelector('#fixed-rule-status');
      const itemName = formData.get('itemName').trim();
      const amount = Number(formData.get('amount'));
      const scheduledDay = Number(formData.get('scheduledDay'));
      const recurrenceType = supportsFixedExpenseScheduling
        ? formData.get('recurrenceType')
        : 'monthly';
      const scheduledMonth = recurrenceType === 'yearly'
        ? Number(formData.get('scheduledMonth'))
        : null;
      if (
        !itemName
        || !Number.isInteger(amount)
        || amount <= 0
        || !Number.isInteger(scheduledDay)
        || scheduledDay < 1
        || scheduledDay > 28
        || (recurrenceType === 'yearly' && (
          !Number.isInteger(scheduledMonth) || scheduledMonth < 1 || scheduledMonth > 12
        ))
      ) {
        status.textContent = '請填寫正確的項目、整數金額與扣款月份／日期。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在新增…';
      try {
        await expenseAdapter.createFixedExpenseRule({
          ledgerId: ledger.id,
          categoryId: formData.get('categoryId'),
          itemName,
          amount,
          paymentMethod: formData.get('paymentMethod'),
          scheduledDay,
          ...(supportsFixedExpenseScheduling ? {
            recurrenceType,
            scheduledMonth,
            sortOrder: Math.max(
              -1,
              ...financialOverview.fixedExpenseRules.map((rule) => Number(rule.sort_order) || 0),
            ) + 1,
          } : {}),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });

    document.querySelectorAll('.fixed-edit-form').forEach((form) => {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const formData = new FormData(form);
        const button = form.querySelector('button[type="submit"]');
        const status = form.querySelector('.form-status');
        const itemName = formData.get('itemName').trim();
        const amount = Number(formData.get('amount'));
        const scheduledDay = Number(formData.get('scheduledDay'));
        const recurrenceType = supportsFixedExpenseScheduling
          ? formData.get('recurrenceType')
          : 'monthly';
        const scheduledMonth = recurrenceType === 'yearly'
          ? Number(formData.get('scheduledMonth'))
          : null;
        if (
          !itemName
          || !Number.isInteger(amount)
          || amount <= 0
          || !Number.isInteger(scheduledDay)
          || scheduledDay < 1
          || scheduledDay > 28
          || (recurrenceType === 'yearly' && (
            !Number.isInteger(scheduledMonth) || scheduledMonth < 1 || scheduledMonth > 12
          ))
        ) {
          status.textContent = '請填寫正確的項目、整數金額與扣款月份／日期。';
          return;
        }

        const categoryId = formData.get('categoryId');
        const paymentMethod = formData.get('paymentMethod');
        const scheduledOn = scheduledDateInAccountingPeriod(
          financialOverview.period.starts_on,
          financialOverview.period.ends_on,
          scheduledDay,
          recurrenceType === 'yearly' ? scheduledMonth : null,
        );
        button.disabled = true;
        status.textContent = '正在儲存…';
        try {
          const editedRule = financialOverview.fixedExpenseRules.find((rule) => rule.id === form.dataset.ruleId);
          const periodOverridesSupported = expenseAdapter.fixedExpensePeriodOverridesSupported === true;
          await expenseAdapter.updateFixedExpenseRule({
            ledgerId: ledger.id,
            ruleId: form.dataset.ruleId,
            categoryId,
            itemName,
            amount: periodOverridesSupported ? (editedRule?.base_amount ?? editedRule?.amount ?? amount) : amount,
            paymentMethod,
            scheduledDay,
            ...(supportsFixedExpenseScheduling ? {
              recurrenceType,
              scheduledMonth,
            } : {}),
          });
          if (periodOverridesSupported) {
            await expenseAdapter.saveFixedExpensePeriodOverride({
              ledgerId: ledger.id,
              ruleId: form.dataset.ruleId,
              accountingPeriodStart: financialOverview.period.starts_on,
              amount,
            });
          }
          await expenseAdapter.syncFixedExpenseEntry({
            ledgerId: ledger.id,
            ruleId: form.dataset.ruleId,
            accountingPeriodStart: financialOverview.period.starts_on,
            categoryId,
            itemName,
            amount,
            paymentMethod,
            occurredAt: `${scheduledOn ?? financialOverview.period.starts_on}T00:00:00+08:00`,
            shouldExist: Boolean(scheduledOn && scheduledOn <= taiwanDateISO()),
          });
          await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
        } catch (error) {
          status.textContent = error.message;
          button.disabled = false;
        }
      });
    });

    document.querySelectorAll('[data-action="delete-fixed-expense"]').forEach((button) => {
      button.addEventListener('click', async () => {
        const confirmed = window.confirm(
          `確定刪除「${button.dataset.ruleName}」？\n已產生的歷史紀錄會保留，未來不會再自動新增。`,
        );
        if (!confirmed) return;

        const originalLabel = button.textContent;
        button.disabled = true;
        button.textContent = '刪除中…';
        try {
          await expenseAdapter.deleteFixedExpenseRule({
            ledgerId: ledger.id,
            ruleId: button.dataset.ruleId,
            retiredAt: new Date().toISOString(),
          });
          await expenseAdapter.syncFixedExpenseEntry({
            ledgerId: ledger.id,
            ruleId: button.dataset.ruleId,
            accountingPeriodStart: financialOverview.period.starts_on,
            shouldExist: false,
          });
          await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
        } catch (error) {
          button.disabled = false;
          button.textContent = originalLabel;
          window.alert(error.message);
        }
      });
    });
  }

  // 歷史週期仍可補登當期收入與上期信用卡帳單；只不允許改動未來預設值。
  if (financialOverview && isHistoricalPeriod) {
    document.querySelectorAll('[data-action="open-income-dialog"]').forEach((button) => {
      button.addEventListener('click', () => openDialog('income-dialog'));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openDialog('income-dialog');
      });
    });

    document.querySelector('#period-finance-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = document.querySelector('#period-finance-status');
      const billValue = String(formData.get('previousCardBillAmount') ?? '').trim();
      const parsedBillValue = billValue === ''
        ? 0
        : parseSignedAmountExpression(billValue, { allowZero: true });
      const billInvestmentValue = String(formData.get('previousCardInvestmentAmount') ?? '').trim();
      const parsedBillInvestment = billInvestmentValue === ''
        ? 0
        : parseSignedAmountExpression(billInvestmentValue, { allowZero: true });
      const limitValue = String(formData.get('livingExpenseLimitAmount') ?? '').trim();
      const parsedLivingExpenseLimit = limitValue === ''
        ? null
        : parseSignedAmountExpression(limitValue, { allowZero: true });
      const updatedSalaryAmount = parseSignedAmountExpression(formData.get('salaryAmount'), { allowZero: true });
      if (
        parsedBillValue === null
        || parsedBillValue < 0
        || updatedSalaryAmount === null
        || (limitValue !== '' && (parsedLivingExpenseLimit === null || parsedLivingExpenseLimit < 0))
      ) {
        status.textContent = '請輸入有效的數字或加減算式；生活開銷上限不可為負數。';
        return;
      }
      if (financialOverview.cardInvestmentSupported
        && (parsedBillInvestment === null || parsedBillInvestment < 0 || parsedBillInvestment > parsedBillValue)) {
        status.textContent = '帳單中的投資金額須介於 0 元與信用卡帳單總額之間。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在儲存…';
      try {
        await expenseAdapter.updateAccountingPeriod({
          ledgerId: ledger.id,
          startsOn: financialOverview.period.starts_on,
          endsOn: financialOverview.period.ends_on,
          salaryAmount: updatedSalaryAmount,
          previousCardBillAmount: parsedBillValue === 0 ? null : parsedBillValue,
          previousCardInvestmentAmount: financialOverview.cardInvestmentSupported
            ? parsedBillInvestment
            : undefined,
          previousCardBillZeroConfirmed: parsedBillValue === 0,
          livingExpenseLimitAmount: parsedLivingExpenseLimit,
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });

    document.querySelector('#other-income-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);
      const button = form.querySelector('button[type="submit"]');
      const status = document.querySelector('#other-income-status');
      const amount = parseSignedAmountExpression(formData.get('amount'));
      if (amount === null) {
        status.textContent = '請輸入有效的數字或加減算式。';
        return;
      }
      button.disabled = true;
      status.textContent = '正在新增…';
      try {
        await expenseAdapter.createOtherIncomeEntry({
          ledgerId: ledger.id,
          name: formData.get('name').trim(),
          amount,
          receivedAt: receivedAtForAccountingPeriod({
            now: new Date(),
            startsOn: financialOverview.period.starts_on,
            endsOn: financialOverview.period.ends_on,
          }),
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  }

  document.querySelectorAll('[data-suggestion-index]').forEach((button) => {
    button.addEventListener('click', () => {
      const entry = suggestions[Number(button.dataset.suggestionIndex)];
      document.querySelector('#expense-amount').value = entry.amount;
      document.querySelector('#expense-item-name').value = entry.item_name;
      document.querySelector('#expense-category').value = entry.category_id;
      document.querySelector(`input[name="paymentMethod"][value="${entry.payment_method}"]`).checked = true;
      const reimbursementInput = document.querySelector('input[name="isReimbursement"]');
      if (reimbursementInput) reimbursementInput.checked = entry.is_reimbursement === true;
      expenseOccurredAtManuallyEdited = false;
      syncExpenseOccurredAt();
      if (button.dataset.action === 'duplicate-expense') {
        const dialog = button.closest('dialog');
        if (dialog?.open) dialog.close();
      }
      document.querySelector('#expense-amount').focus();
    });
  });

  document.querySelectorAll('[data-action="delete-expense"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const confirmed = window.confirm(
        `確定刪除「$${formatAmount(Number(button.dataset.entryAmount))}・${button.dataset.entryName}」？`,
      );
      if (!confirmed) return;

      button.disabled = true;
      try {
        await expenseAdapter.deleteExpenseEntry({
          ledgerId: ledger.id,
          entryId: button.dataset.entryId,
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        button.disabled = false;
        window.alert(error.message);
      }
    });
  });

  document.querySelectorAll('[data-action="delete-other-income"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const confirmed = window.confirm(
        `確定刪除其他收入「${button.dataset.incomeName}・$${formatAmount(Number(button.dataset.incomeAmount))}」？`,
      );
      if (!confirmed) return;

      button.disabled = true;
      try {
        await expenseAdapter.deleteOtherIncomeEntry({
          ledgerId: ledger.id,
          incomeId: button.dataset.incomeId,
        });
        await renderLedger(ledger, user, expenseAdapter, activeStartsOn);
      } catch (error) {
        button.disabled = false;
        window.alert(error.message);
      }
    });
  });

  if (persistViewData) {
    saveCachedLedgerView({
      ledger,
      user,
      selectedStartsOn: financialOverview?.period?.starts_on ?? selectedStartsOn,
      viewData: resolvedViewData,
      renderedHtml: app.innerHTML,
    });
  }
  if (shouldReopenSettingsDialog) openDialog('ledger-settings-dialog');
}

function ledgerViewHasUnsavedExpenseDraft() {
  const form = document.querySelector('#expense-form');
  if (!form) return false;
  return Boolean(
    form.querySelector('[name="amount"]')?.value.trim()
    || form.querySelector('[name="itemName"]')?.value.trim()
    || form.querySelector('button[type="submit"]')?.disabled,
  );
}

function appendOptimisticExpenseToViewData(viewData, createdEntry) {
  if (!viewData?.financialOverview || !createdEntry?.id) return null;

  const normalizedEntry = {
    ...createdEntry,
    amount: Number(createdEntry.amount ?? 0),
    item_name: createdEntry.item_name ?? createdEntry.itemName ?? '',
    item_detail: createdEntry.item_detail ?? createdEntry.itemDetail ?? '',
    category_id: createdEntry.category_id ?? createdEntry.categoryId,
    payment_method: createdEntry.payment_method ?? createdEntry.paymentMethod,
    occurred_at: createdEntry.occurred_at ?? createdEntry.occurredAt,
    created_at: createdEntry.created_at ?? new Date().toISOString(),
    is_fixed: false,
    include_in_daily_average: createdEntry.include_in_daily_average !== false,
  };
  const appendUniqueAndSort = (entries) => [
    ...entries.filter((entry) => entry.id !== normalizedEntry.id),
    normalizedEntry,
  ].sort((left, right) => new Date(right.occurred_at) - new Date(left.occurred_at));

  const entries = appendUniqueAndSort(viewData.entries ?? []);
  const existingAnalysisEntries = viewData.analysisEntries ?? viewData.entries ?? [];
  const period = viewData.financialOverview.period;
  const previousPeriod = viewData.financialOverview.previousPeriod ?? period;
  const occurredAt = new Date(normalizedEntry.occurred_at);
  const analysisStart = localDateFromISO(previousPeriod.starts_on);
  const analysisEnd = new Date(localDateFromISO(period.ends_on).getTime() + 86_400_000);
  const analysisEntries = occurredAt >= analysisStart && occurredAt < analysisEnd
    ? appendUniqueAndSort(existingAnalysisEntries)
    : existingAnalysisEntries;

  return {
    ...viewData,
    entries,
    analysisEntries,
    cacheable: true,
  };
}

async function bootstrap() {
  if (!configured()) {
    renderSetup();
    return;
  }

  const storedSession = readSession();
  if (!storedSession) {
    renderSignIn();
    return;
  }

  const cachedLedgerView = readCachedLedgerView(storedSession);
  const activeTravelSelection = readActiveTravelTrip();
  if (activeTravelSelection) setTravelBrowserTheme(true);
  const connection = new SupabaseConnection({
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
    accessToken: storedSession.accessToken,
    accessTokenProvider: ({ forceRefresh = false } = {}) => getAccessToken(
      readSession(),
      { forceRefresh },
    ),
  });
  const expenseAdapter = new SupabaseLedgerAdapter(connection);

  const cachedSnapshotRendered = activeTravelSelection ? false : renderCachedLedgerSnapshot(cachedLedgerView);
  if (cachedSnapshotRendered) {
    // 先讓瀏覽器繪製上一個完整畫面，再在背景同步最新資料。
    ledgerViewSyncBaseline = ledgerViewInteractionVersion;
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  } else if (cachedLedgerView && !activeTravelSelection) {
    await renderLedger(
      cachedLedgerView.ledger,
      cachedLedgerView.user,
      expenseAdapter,
      cachedLedgerView.selectedStartsOn,
      { viewData: cachedLedgerView.viewData, persistViewData: false },
    );
    ledgerViewSyncBaseline = ledgerViewInteractionVersion;
  } else {
    renderLedgerResume();
  }

  try {
    if (cachedSnapshotRendered) {
      // 首幀完成後立刻補上互動事件；網路同步仍在其後進行。
      await renderLedger(
        cachedLedgerView.ledger,
        cachedLedgerView.user,
        expenseAdapter,
        cachedLedgerView.selectedStartsOn,
        { viewData: cachedLedgerView.viewData, persistViewData: false },
      );
      ledgerViewSyncBaseline = ledgerViewInteractionVersion;
    }
    const accessToken = await getAccessToken(storedSession);
    if (!accessToken) {
      window.localStorage.removeItem('daily-ledger-session');
      clearCachedLedgerView();
      renderSignIn();
      return;
    }
    connection.accessToken = accessToken;

    const user = await connection.getUser();
    const ledgerModule = new LedgerModule(expenseAdapter);
    const ledger = await ledgerModule.provisionPersonalLedger({
      userId: user.id,
      displayName: user.user_metadata?.full_name || user.email?.split('@')[0],
    });
    if (activeTravelSelection && activeTravelSelection.ledgerId !== ledger.id) {
      window.localStorage.removeItem(ACTIVE_TRAVEL_STORAGE_KEY);
      setTravelBrowserTheme(false);
    }
    if (activeTravelSelection?.ledgerId === ledger.id && activeTravelSelection.tripId) {
      try {
        await enterTravelMode(ledger, user, expenseAdapter, activeTravelSelection.tripId);
        return;
      } catch (_error) {
        window.localStorage.removeItem(ACTIVE_TRAVEL_STORAGE_KEY);
        setTravelBrowserTheme(false);
      }
    }
    const freshViewData = await loadLedgerViewData(ledger, expenseAdapter);

    if (!cachedLedgerView) {
      await renderLedger(ledger, user, expenseAdapter, null, { viewData: freshViewData });
    } else if (!ledgerViewHasActiveDraft()) {
      await renderLedger(ledger, user, expenseAdapter, null, { viewData: freshViewData });
    } else {
      saveCachedLedgerView({
        ledger,
        user,
        selectedStartsOn: freshViewData.financialOverview?.period?.starts_on ?? null,
        viewData: freshViewData,
      });
    }
  } catch (error) {
    if (cachedLedgerView) {
      app.querySelector('.ledger-home')?.removeAttribute('aria-busy');
      const status = document.querySelector('#expense-status');
      if (status) status.textContent = '目前顯示上次同步資料，恢復連線後即可繼續記帳。';
      return;
    }
    app.innerHTML = `
      <main class="auth-card">
        <p class="eyebrow">每日帳本</p>
        <h1>無法準備帳本</h1>
        <p>${error.message}</p>
        <button class="google-button" type="button" id="retry-sign-in">重新登入</button>
      </main>`;
    document.querySelector('#retry-sign-in').addEventListener('click', () => {
      window.localStorage.removeItem('daily-ledger-session');
      clearCachedLedgerView();
      renderSignIn();
    });
  }
}

bootstrap();
