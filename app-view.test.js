import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const appSource = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const stylesSource = await readFile(new URL('./styles.css', import.meta.url), 'utf8');

test('本期總覽包含分類圓餅圖與各分類占比', () => {
  assert.match(appSource, /class="expense-pie"/);
  assert.match(appSource, /本期開銷分類占比/);
  assert.match(appSource, /category\.amount \/ personalGeneratedExpenseTotal/);
  assert.match(
    appSource,
    /\.filter\(\(category\) => category\.amount > 0\)\s*\.sort\(\(left, right\) => right\.amount - left\.amount\)/,
  );
});

test('新增自訂分類後前十六個分類仍使用不重複的圓餅圖顏色', () => {
  const paletteSource = appSource.match(/const chartColors = \[([^\]]+)\]/)?.[1] ?? '';
  const chartColors = Array.from(
    paletteSource.matchAll(/'([^']+)'/g),
    (match) => match[1],
  );

  assert.ok(chartColors.length >= 16, '圓餅圖至少需要十六個分類色');
  assert.equal(new Set(chartColors.slice(0, 16)).size, 16, '前十六個分類色不可重複');
});

test('開銷紀錄清楚顯示每筆開銷的日期與時間', () => {
  assert.match(appSource, /class="entry-date"/);
  assert.match(appSource, /<time datetime=/);
  assert.match(appSource, /day\.key\.replaceAll\('-', '\/'\)/);
  assert.match(appSource, /formatEntryTime\(entry\.occurred_at\)/);
});

test('開銷紀錄移除大型標題，並可記住顯示最近 5、10、15 天或全部', () => {
  assert.match(appSource, /<p class="eyebrow">開銷紀錄<\/p>/);
  assert.doesNotMatch(appSource, /<h2>近期紀錄<\/h2>/);
  assert.match(appSource, /HISTORY_DISPLAY_LIMIT_OPTIONS = \['5', '10', '15', 'all'\]/);
  assert.match(appSource, /daily-ledger-history-display-limit/);
  assert.match(appSource, /id="history-display-limit"/);
  assert.match(appSource, /最近 5 天/);
  assert.match(appSource, /最近 10 天/);
  assert.match(appSource, /最近 15 天/);
  assert.match(appSource, />全部</);
  assert.match(appSource, /row\.hidden = limit !== 'all' && index >= Number\(limit\)/);
  assert.match(stylesSource, /\.history-heading/);
  assert.match(stylesSource, /\.history-list/);
});

test('開銷紀錄旁可開啟歷史名稱搜尋，從新到舊查看相符開銷內容', () => {
  assert.match(appSource, /data-action="open-expense-search"/);
  assert.match(appSource, /id="expense-search-page"/);
  assert.match(appSource, /id="expense-search-input"/);
  assert.match(appSource, /expenseAdapter\.searchExpenseEntries/);
  assert.match(appSource, /new Date\(right\.occurred_at\) - new Date\(left\.occurred_at\)/);
  assert.match(appSource, /data-search-result-index/);
  assert.match(appSource, /id="search-expense-dialog"/);
  assert.match(appSource, /id="search-expense-edit-dialog"/);
  assert.match(appSource, /class="finance-dialog expense-edit-dialog search-expense-edit-dialog"/);
  assert.match(appSource, /id="search-expense-edit-form"/);
  assert.doesNotMatch(appSource, /openDialog\(existingEditDialog\.id\)/);
  assert.match(appSource, /updateExpenseEntry/);
  assert.doesNotMatch(appSource, /class="expense-search-close"/);
  assert.match(appSource, /openSearchExpenseDetail/);
  assert.match(appSource, /ledgerHome\.dataset\.mobileView = 'search'/);
  assert.match(appSource, /existingExpenseSearchKeyword = app\.querySelector\('#expense-search-input'\)\?\.value\.trim\(\) \|\| ''/);
  assert.match(appSource, /expenseSearchInput\.value = existingExpenseSearchKeyword/);
  assert.match(appSource, /runExpenseSearch\(\);/);
  assert.match(appSource, /onBack: closeExpenseSearch/);
  assert.match(stylesSource, /\.history-search-button/);
  assert.match(stylesSource, /\.expense-search-page/);
  assert.match(stylesSource, /\.expense-search-form/);
  assert.match(stylesSource, /:not\(\.search-expense-edit-dialog\)/);
});

test('搜尋提示與離線歷史搜尋皆包含細項', () => {
  assert.match(appSource, /搜尋項目名稱或細項/);
  const searchFunction = appSource.match(/const searchEntriesFromLoadedHistory = \(keyword\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(searchFunction);
  const matchedIds = runInNewContext(
    `${searchFunction}\nsearchEntriesFromLoadedHistory('退款').map((entry) => entry.id)`,
    {
      entries: [
        { id: 'name-match', item_name: '退款', item_detail: '' },
        { id: 'detail-match', item_name: '午餐', item_detail: '朋友退款 350' },
        { id: 'unmatched', item_name: '晚餐', item_detail: null },
      ],
    },
  );
  assert.deepEqual(Array.from(matchedIds), ['name-match', 'detail-match']);
});

test('登入後頂部只保留使用者縮寫與可展開的帳號選單', () => {
  assert.match(appSource, /class="user-avatar"/);
  assert.match(appSource, /<details class="user-menu">/);
  assert.match(appSource, /class="user-menu-popover"/);
  assert.doesNotMatch(appSource, /<section class="welcome-panel">/);
  assert.doesNotMatch(appSource, /<section class="category-panel">/);
});

test('登入頁不顯示已過時的 Google Cloud 等待提示', () => {
  assert.match(appSource, /id="google-sign-in">使用 Google 繼續<\/button>/);
  assert.doesNotMatch(appSource, /Google 登入正在等待 Google Cloud 設定完成/);
  assert.doesNotMatch(appSource, /class="sign-in-hint"/);
  assert.doesNotMatch(stylesSource, /\.sign-in-hint/);
});

test('右上角選單可開啟帳本設定並管理自訂分類與週期起始日', () => {
  assert.match(appSource, /data-action="open-ledger-settings"/);
  assert.match(appSource, /id="ledger-settings-dialog"/);
  assert.match(appSource, /id="category-create-form"/);
  assert.match(appSource, /class="category-settings-form"/);
  assert.match(appSource, /createCategory/);
  assert.match(appSource, /updateCategory/);
  assert.match(appSource, /data-action="delete-category"/);
  assert.match(appSource, /data-action="delete-category-with-replacement"/);
  assert.match(appSource, /expenseAdapter\.deleteCategory/);
  assert.doesNotMatch(appSource, /data-action="toggle-category"/);
  assert.match(appSource, /error\.code === 'CATEGORY_IN_USE'[\s\S]*category-delete-replacement/);
  assert.match(appSource, /replacementCategoryId,[\s\S]*ledger\.categories = ledger\.categories\.filter/);
  assert.match(appSource, /name="cycleStartDay"[^>]*min="1"[^>]*max="28"/);
  assert.match(appSource, /id="cycle-settings-form"/);
  assert.match(appSource, /<details class="settings-collapsible"[\s\S]*<strong>帳務週期<\/strong>[\s\S]*settings-collapsible-toggle/);
  assert.match(stylesSource, /\.settings-dialog/);
  assert.match(stylesSource, /\.category-settings-list/);
});

test('所有彈窗開啟時鎖定背景捲動，關閉後再恢復原本位置', () => {
  assert.match(appSource, /function setModalBackgroundLocked\(isLocked, \{ force = false \} = \{\}\)/);
  assert.match(appSource, /const openDialog = \(dialogId\) => \{[\s\S]*setModalBackgroundLocked\(true\)[\s\S]*dialog\.showModal\(\)/);
  assert.match(appSource, /dialog\.addEventListener\('close', \(\) => setModalBackgroundLocked\(false\)\)/);
  assert.match(appSource, /cleanupLedgerView = \(\) => \{\s*setModalBackgroundLocked\(false, \{ force: true \}\)/);
  assert.match(stylesSource, /html\.has-open-modal,\s*html\.has-open-modal body\s*\{[^}]*overflow:\s*hidden;/);
});

test('儲存開銷先立即套用畫面，再在背景同步完整帳本', () => {
  assert.match(appSource, /function appendOptimisticExpenseToViewData\(viewData, createdEntry\)/);
  const submitStart = appSource.indexOf("document.querySelector('#expense-form').addEventListener");
  const submitEnd = appSource.indexOf('const openDialog =', submitStart);
  const submitSource = appSource.slice(submitStart, submitEnd);
  assert.match(submitSource, /appendOptimisticExpenseToViewData\(activeLedgerViewData, createdEntry\)/);
  assert.match(submitSource, /showExpenseSavedToast\([\s\S]*?\);[\s\S]*?void renderLedger\(/);
});

test('已保存登入狀態時直接顯示帳本啟動畫面，不會先閃過登入頁', () => {
  assert.match(appSource, /async function getAccessToken\(session = readSession\(\), \{ forceRefresh = false \} = \{\}\)/);
  assert.match(
    appSource,
    /async function bootstrap\(\)[\s\S]*const storedSession = readSession\(\);[\s\S]*if \(!storedSession\) \{[\s\S]*renderSignIn\(\);[\s\S]*return;[\s\S]*\}[\s\S]*renderLedgerResume\(\);[\s\S]*const accessToken = await getAccessToken\(storedSession\);/,
  );
  assert.doesNotMatch(appSource, /if \(!app\.firstElementChild\) renderSignIn\(\);/);
  assert.match(appSource, /class="ledger-resume"/);
  assert.doesNotMatch(appSource, />正在準備你的帳本</);
});

test('已登入重新開啟時先顯示可操作快取，再於背景同步雲端資料', () => {
  const bootstrapSource = appSource.slice(
    appSource.indexOf('async function bootstrap()'),
    appSource.indexOf('\nbootstrap();'),
  );
  const cachedViewReadIndex = bootstrapSource.indexOf(
    'const cachedLedgerView = readCachedLedgerView(storedSession);',
  );
  const tokenRefreshIndex = bootstrapSource.indexOf('await getAccessToken(storedSession)');

  assert.ok(cachedViewReadIndex >= 0, '應讀取前一次成功同步的帳本畫面');
  assert.ok(tokenRefreshIndex >= 0, '應保留登入憑證更新流程');
  assert.ok(
    cachedViewReadIndex < tokenRefreshIndex,
    '本機帳本畫面必須在等待網路前顯示',
  );
  assert.match(
    bootstrapSource,
    /if \(cachedLedgerView\)[\s\S]*viewData: cachedLedgerView\.viewData/,
  );
  assert.match(appSource, /function ledgerViewHasActiveDraft\(\)/);
  assert.match(
    bootstrapSource,
    /ledgerViewSyncBaseline = ledgerViewInteractionVersion/,
  );
  assert.match(
    bootstrapSource,
    /if \(!ledgerViewHasActiveDraft\(\)\)[\s\S]*viewData: freshViewData/,
  );
});

test('重新開啟時先注入上次渲染畫面，避免等待完整帳本重建才首次繪製', () => {
  const bootstrapSource = appSource.slice(
    appSource.indexOf('async function bootstrap()'),
    appSource.indexOf('\nbootstrap();'),
  );
  assert.match(appSource, /function renderCachedLedgerSnapshot\(cachedLedgerView\)/);
  assert.match(bootstrapSource, /renderCachedLedgerSnapshot\(cachedLedgerView\)/);
  assert.match(appSource, /renderedHtml/);
});

test('首次啟動時帳務週期、設定、固定開銷與歷史資料會並行讀取', () => {
  const loaderSource = appSource.slice(
    appSource.indexOf('async function loadLedgerViewData'),
    appSource.indexOf('async function renderLedger'),
  );

  assert.match(loaderSource, /const entriesPromise = expenseAdapter\.listExpenseEntries/);
  assert.match(
    loaderSource,
    /await Promise\.all\(\[[\s\S]*ensureCurrentAccountingPeriod[\s\S]*getFinancialSettings[\s\S]*listFixedExpenseRules/,
  );
});

test('所有帳務請求都能取得最新登入憑證且共用同一個刷新作業', () => {
  assert.match(appSource, /let accessTokenRefreshPromise = null;/);
  assert.match(appSource, /if \(!accessTokenRefreshPromise\)/);
  assert.match(appSource, /accessTokenProvider: \(\{ forceRefresh = false \} = \{\}\) => getAccessToken/);
  assert.match(appSource, /readSession\(\),\s*\{ forceRefresh \}/);
});

test('本期摘要以乾淨文字顯示收入、現金、信用卡、總開銷、固定開銷及可存額', () => {
  const summarySource = appSource.slice(
    appSource.indexOf('<section class="summary-panel"'),
    appSource.indexOf('${analysisPage}'),
  );
  assert.match(summarySource, /本期收入/);
  assert.match(summarySource, /<span>現金開銷<\/span>/);
  assert.match(summarySource, /<span>信用卡開銷<\/span>/);
  assert.match(summarySource, /<span>總開銷<\/span>/);
  assert.doesNotMatch(summarySource, /非固定/);
  assert.match(summarySource, /本期固定開銷/);
  assert.doesNotMatch(summarySource, /本期可存額/);
  assert.doesNotMatch(summarySource, /待輸入帳單/);
});

test('現金與信用卡摘要長按半秒可查看同口徑清單，輕點仍可開啟手機帳務', () => {
  const selectionSource = appSource.match(/const creditCardEntriesForSummary = periodEntries[\s\S]*?;/)?.[0];
  assert.ok(selectionSource);
  const selected = runInNewContext(
    `${selectionSource}\ncreditCardEntriesForSummary.map((entry) => entry.id)`,
    {
      periodEntries: [
        { id: 'cash', is_fixed: false, payment_method: 'cash', occurred_at: '2026-08-08' },
        { id: 'fixed-card', is_fixed: true, payment_method: 'credit_card', occurred_at: '2026-08-08' },
        { id: 'card-old', is_fixed: false, payment_method: 'credit_card', occurred_at: '2026-08-06' },
        { id: 'card-new', is_fixed: false, payment_method: 'credit_card', occurred_at: '2026-08-09' },
      ],
      isInvestment: () => false,
    },
  );
  assert.deepEqual(Array.from(selected), ['card-new', 'card-old']);
  const cashSelectionSource = appSource.match(/const cashEntriesForSummary = periodEntries[\s\S]*?;/)?.[0];
  const cashItemsSource = appSource.match(/const cashSummaryItems = \[[\s\S]*?\.sort\(\(left, right\) => new Date\(right\.occurredAt\) - new Date\(left\.occurredAt\)\);/)?.[0];
  assert.ok(cashSelectionSource);
  assert.ok(cashItemsSource);
  const cashItems = runInNewContext(
    `${cashSelectionSource}\n${cashItemsSource}\ncashSummaryItems`,
    {
      periodEntries: [
        { id: 'cash', item_name: '晚餐', amount: 500, payment_method: 'cash', occurred_at: '2026-08-06' },
        { id: 'refund', item_name: '退款', amount: 70, payment_method: 'cash', is_reimbursement: true, occurred_at: '2026-08-08' },
        { id: 'fixed', item_name: '房租', amount: 9000, payment_method: 'cash', is_fixed: true, occurred_at: '2026-08-08' },
        { id: 'card', item_name: '午餐', amount: 100, payment_method: 'credit_card', occurred_at: '2026-08-08' },
      ],
      expenseAdvances: [{ debtorName: '朋友', repayments: [{ id: 'repayment', amount: 300, receivedAt: '2026-08-09' }] }],
      periodAdvanceRepayments: [{ id: 'repayment', amount: 300, receivedAt: '2026-08-09' }],
      advancesByRepaymentId: new Map([['repayment', { debtorName: '朋友' }]]),
      investmentRepaymentIds: new Set(),
      isInvestment: () => false,
    },
  );
  assert.deepEqual(Array.from(cashItems, (item) => item.name), ['代墊收回・朋友', '退款（收回款）', '晚餐']);
  assert.equal(cashItems.reduce((total, item) => total + item.amount, 0), 130);
  assert.match(appSource, /class="summary-expense-trigger summary-cash-trigger"[^>]*aria-expanded="false"/);
  assert.match(appSource, /id="summary-cash-popover"/);
  assert.match(appSource, /class="summary-expense-trigger summary-credit-card-trigger"[^>]*aria-expanded="false"/);
  assert.match(appSource, /id="summary-credit-card-popover"/);
  assert.match(appSource, /longPressTimer = window\.setTimeout\([\s\S]*?}, 500\)/);
  assert.match(appSource, /if \(longPressTriggered\)[\s\S]*?event\.preventDefault\(\);[\s\S]*?return;/);
  assert.match(appSource, /escapeHtml\(item\.name\)/);
  assert.match(appSource, /item\.amount < 0 \? '−' : ''/);
  assert.match(appSource, /else if \(window\.innerWidth < 900\) \{\s*showMobileFinance\(\)/);
  assert.match(stylesSource, /\.summary-expense-trigger \{ position: relative; z-index: 3; \}/);
  assert.match(stylesSource, /\.summary-panel \.summary-expense-popover\[hidden\] \{ display: none; \}/);
});

test('投資摘要位於右下角，長按可查看獨立清單', () => {
  const summarySource = appSource.slice(
    appSource.indexOf('<section class="summary-panel"'),
    appSource.indexOf('${savingsSummaryMarkup}'),
  );
  assert.match(summarySource, /本期固定開銷[\s\S]*summary-investment-trigger/);
  assert.match(summarySource, /summary-investment-trigger[^>]*aria-expanded="false"/);
  assert.match(summarySource, /id="summary-investment-popover"/);
  assert.match(appSource, /trigger: document\.querySelector\('\.summary-investment-trigger'\)[\s\S]*items: investmentSummaryItems/);
  assert.match(appSource, /const isInvestment = \(entry\) => investmentCategoryIds\.has\(entry\.category_id\)/);
  assert.match(appSource, /spentAmount: personalNonFixedExpenseTotal/);
  assert.match(appSource, /investmentCashEffect[\s\S]*現金減少/);
  assert.match(appSource, /現金淨變動[\s\S]*cashFlowAmount/);
});

test('快速記帳以同款窄卡片提供預設關閉的收回款勾選框', () => {
  assert.match(appSource, /class="payment-method-controls"/);
  assert.match(appSource, /class="reimbursement-toggle"/);
  assert.match(appSource, /name="isReimbursement" type="checkbox"/);
  assert.match(stylesSource, /\.reimbursement-toggle[\s\S]*border-radius: 9px/);
  assert.match(stylesSource, /\.reimbursement-toggle input[\s\S]*border-radius: 50%/);
});

test('編輯開銷時將收回款放在納入日常平均開銷右側', () => {
  assert.match(appSource, /expense-edit-toggle-row[\s\S]*daily-average-toggle[\s\S]*reimbursement-edit-toggle/);
  assert.match(stylesSource, /\.expense-edit-toggle-row\s*\{[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
});

test('現金與收回款選取圓點使用一致的亮藍色', () => {
  assert.match(stylesSource, /\.payment-method-fieldset input\[type="radio"\][^}]*accent-color:\s*#168df0/);
  assert.match(stylesSource, /\.reimbursement-toggle input:checked,[\s\S]*radial-gradient\(circle, #fff 0 3px, #168df0 3px 100%\)/);
  assert.match(stylesSource, /\.reimbursement-edit-toggle input:checked[\s\S]*radial-gradient\(circle, #dce5dd 0 3px, #168df0 3px 100%\)/);
});

test('收回款勾選框不可因資料庫欄位支援狀態而直接禁用', () => {
  assert.doesNotMatch(
    appSource,
    /name="isReimbursement"[^>]*\$\{reimbursementSupported \? '' : 'disabled'\}/,
  );
  assert.match(appSource, /isReimbursement[\s\S]*尚未升級/);
});

test('首頁本期可存額獨立顯示在摘要卡下方', () => {
  const summaryIndex = appSource.indexOf('<section class="summary-panel"');
  const savingsIndex = appSource.indexOf('${savingsSummaryMarkup}');
  const savingsMarkupIndex = appSource.indexOf('const savingsSummaryMarkup');
  assert.ok(summaryIndex >= 0);
  assert.ok(savingsIndex > summaryIndex);
  assert.ok(savingsMarkupIndex >= 0);
  assert.match(appSource.slice(savingsMarkupIndex), /savings-summary-panel[\s\S]*本月收支結餘/);
  const savingsMarkupSource = appSource.slice(savingsMarkupIndex, appSource.indexOf('const supportsFixedExpenseScheduling'));
  assert.match(savingsMarkupSource, /savings-summary-breakdown/);
  assert.doesNotMatch(savingsMarkupSource, /NT\$/);
  assert.match(savingsMarkupSource, /收入[\s\S]*總開銷/);
  assert.match(stylesSource, /\.savings-summary-panel\s*\{\s*padding:\s*0;/);
  assert.match(stylesSource, /\.savings-summary-card\s*\{[^}]*border:\s*0;/);
  assert.match(stylesSource, /\.savings-summary-card\s*\{[^}]*background:\s*white;/);
  assert.match(stylesSource, /\.savings-summary-card\s*\{[^}]*background:\s*#172119;/);
});

test('本期摘要保留代墊淨額計算但不加入註解小字或特殊金額顏色', () => {
  const summarySource = appSource.slice(
    appSource.indexOf('<section class="summary-panel"'),
    appSource.indexOf('${analysisPage}'),
  );
  assert.match(summarySource, /cashSummaryDisplayAmount/);
  assert.match(appSource, /const cashSummaryDisplayAmount = `\$\{netCashOutflowTotal < 0/);
  assert.match(summarySource, /personalNonFixedExpenseTotal/);
  assert.doesNotMatch(summarySource, /<small>/);
  assert.doesNotMatch(stylesSource, /\.net-cash-summary/);
});

test('桌面版使用多欄一頁式總覽，手機版仍維持單欄', () => {
  assert.match(stylesSource, /@media \(min-width: 900px\)[\s\S]*grid-template-areas/);
  assert.match(stylesSource, /@media \(min-width: 1240px\)[\s\S]*"chart quick finance"/);
  assert.match(stylesSource, /grid-template-columns: repeat\(6, minmax\(0, 1fr\)\)/);
});

test('手機版打開先顯示快速記帳與近期紀錄，並移除佔空間的大標題', () => {
  assert.doesNotMatch(appSource, /<h2>新增一筆開銷<\/h2>/);
  assert.match(stylesSource, /@media \(max-width: 899px\)/);
  assert.match(stylesSource, /\.quick-entry-panel \{ order: -20;/);
  assert.match(stylesSource, /\.history-panel \{ order: -10;/);
});

test('手機版底部提供記帳、總覽與帳務三個快速跳轉入口', () => {
  assert.match(appSource, /class="mobile-bottom-nav"/);
  assert.match(appSource, /data-mobile-nav="record"/);
  assert.match(appSource, /data-mobile-nav="overview"/);
  assert.match(appSource, /data-mobile-nav="finance"/);
  assert.match(appSource, /scrollIntoView/);
  assert.match(stylesSource, /\.mobile-bottom-nav/);
  assert.match(stylesSource, /env\(safe-area-inset-bottom\)/);
});

test('手機摘要卡可開啟獨立帳務管理頁並保留桌面完整資訊', () => {
  assert.match(appSource, /data-action="open-mobile-finance"/);
  assert.match(appSource, /class="mobile-finance-heading"/);
  assert.match(appSource, /data-action="close-mobile-finance"/);
  assert.match(appSource, /data-mobile-view="\$\{preferredMobileView\}"/);
  assert.match(appSource, /const existingLedgerView = app\.querySelector\('\.ledger-home'\)\?\.dataset\.mobileView;/);
  assert.match(appSource, /\['finance', 'analysis'\]\.includes\(existingLedgerView\)/);
  assert.match(appSource, /ledgerHome\.dataset\.mobileView = 'finance'/);
  assert.match(appSource, /ledgerHome\.dataset\.mobileView = 'main'/);
  assert.match(
    stylesSource,
    /@media \(max-width: 899px\)[\s\S]*\.finance-panel\s*\{[^}]*display:\s*none;/,
  );
  assert.match(
    stylesSource,
    /\.ledger-home\[data-mobile-view="finance"\] > \.finance-panel\s*\{[^}]*display:\s*grid;/,
  );
  assert.match(stylesSource, /@media \(min-width: 900px\)[\s\S]*\.finance-panel \{ grid-area: finance; \}/);
});

test('整張圓餅圖卡片可開啟含年度總覽的消費分析長頁', () => {
  assert.match(appSource, /data-action="open-analysis" role="button" tabindex="0"/);
  assert.match(appSource, /buildExpenseAnalysis\(\{/);
  assert.match(appSource, /buildAnnualFinancialForecast\(\{/);
  assert.match(appSource, /年度總覽/);
  assert.match(appSource, /年度週期從/);
  const analysisSettingsIndex = appSource.indexOf('<strong>消費分析分類</strong>');
  const annualSettingsIndex = appSource.indexOf('<strong>年度預估</strong>');
  assert.ok(analysisSettingsIndex >= 0 && annualSettingsIndex > analysisSettingsIndex);
  assert.match(appSource, /預估年終/);
  assert.match(appSource, /預估分紅/);
  assert.match(appSource, /class="analysis-page"/);
  assert.doesNotMatch(appSource, /01・生活全貌/);
  assert.doesNotMatch(appSource, /非固定開銷 Top 10/);
  assert.match(appSource, /ledgerHome\.dataset\.mobileView = 'analysis'/);
  assert.match(appSource, /data-action="close-analysis"/);
  assert.match(appSource, /animatedSurface: analysisPanel/);
  assert.match(appSource, /annualForecastDisplayValues\(annualForecast\)/);
  assert.match(appSource, /年度收入<\/span><strong>NT\$ \$\{formatAmount\(annualDisplay\.annualIncome\)\}/);
  assert.match(appSource, /每月平均收入 NT\$ \$\{formatAmount\(Math\.round\(annualDisplay\.salaryAnnualIncome \/ 12\)\)\} × 12 ＋ 分紅、年終 NT\$ \$\{formatAmount\(annualDisplay\.supplementalIncome\)\}/);
  assert.match(appSource, /平均每月可存 NT\$ \$\{formatAmount\(annualDisplay\.averageMonthlySavings\)\}/);
});

test('本期可存額會顯示收入、開銷與上月信用卡的計算式', () => {
  assert.match(appSource, /savingsBreakdown/);
  assert.match(appSource, /本月總收入/);
  assert.match(appSource, /現金開銷/);
  assert.match(appSource, /固定開銷（現金）/);
  assert.match(appSource, /信用卡帳單（不含投資）/);
  assert.match(appSource, /name="previousCardInvestmentAmount"/);
  assert.match(appSource, /parsedBillInvestment > parsedBillValue/);
  assert.match(appSource, /class="analysis-savings-breakdown"/);
  assert.doesNotMatch(appSource, /class="savings-formula"/);
});

test('分析內頁可切換帳務週期並使用文青風響應式卡片', () => {
  assert.match(appSource, /data-analysis-period-direction="previous"/);
  assert.match(appSource, /data-analysis-period-direction="next"/);
  assert.match(stylesSource, /\.ledger-home\[data-mobile-view="analysis"\] > \.analysis-page/);
  assert.match(stylesSource, /background:\s*#f4f0e5/);
  assert.match(stylesSource, /font-family:\s*"Noto Serif TC"/);
  assert.match(stylesSource, /@media \(min-width: 1000px\)[\s\S]*grid-template-columns:\s*repeat\(2/);
  assert.match(stylesSource, /@media \(max-width: 899px\)[\s\S]*\.analysis-total-grid,[\s\S]*grid-template-columns:\s*1fr/);
});

test('七項消費分析入口位於圓餅圖卡片左下方並避開右側百分比', () => {
  assert.match(stylesSource, /\.chart-enter-hint\s*\{[^}]*justify-self:\s*start;[^}]*justify-content:\s*flex-start;/);
});

test('帳本建立者可設定分類分析性質與店家別名', () => {
  assert.match(appSource, /class="category-analysis-form"/);
  assert.match(appSource, /name="analysisNature"/);
  assert.match(appSource, /class="merchant-settings-form"/);
  assert.match(appSource, /id="merchant-create-form"/);
  assert.match(appSource, /saveMerchantGroup/);
  assert.match(appSource, /retireMerchantGroup/);
  assert.match(appSource, /規則只改變分析分組，不會修改原始記帳名稱/);
});

test('速食店與超商設定預設折疊，需要時可展開編輯', () => {
  assert.match(appSource, /class="merchant-settings-collapsible"/);
  assert.match(appSource, /<details class="merchant-settings-collapsible"/);
  assert.match(appSource, /merchant-settings-summary-toggle/);
  assert.match(appSource, /class="merchant-settings-content"/);
  assert.match(appSource, /class="settings-collapsible-toggle merchant-settings-summary-toggle"/);
  assert.match(stylesSource, /\.merchant-settings-collapsible\[open\]/);
});

test('帳本設定的年度預估、消費分析分類與自訂分類預設收合', () => {
  assert.match(appSource, /<details class="settings-collapsible"[\s\S]*<strong>自訂分類<\/strong>/);
  assert.match(appSource, /<details class="settings-collapsible"[\s\S]*<strong>消費分析分類<\/strong>/);
  assert.match(appSource, /<details class="settings-collapsible"[\s\S]*<strong>年度預估<\/strong>/);
  assert.match(appSource, /class="settings-collapsible-content"/);
  assert.match(stylesSource, /\.settings-collapsible\[open\] \.settings-collapsible-toggle::before/);
  assert.match(stylesSource, /\.settings-collapsible-toggle::before,[\s\S]*content: '▶'/);
  assert.match(stylesSource, /\.settings-collapsible\[open\] \.settings-collapsible-toggle::before,[\s\S]*content: '▼'/);
});

test('各國生活費基準不提供帳本設定介面', () => {
  assert.match(appSource, /countryBaselinesFromSettings/);
  assert.doesNotMatch(appSource, /id="country-baseline-settings-form"/);
  assert.doesNotMatch(appSource, /各國生活費基準/);
  assert.doesNotMatch(stylesSource, /\.country-baseline-inputs/);
});

test('手機所有內頁可向右滑動關閉或返回上一頁', () => {
  assert.match(appSource, /const installSwipeBackGesture = \(\{/);
  assert.match(appSource, /gestureTarget\.addEventListener\('touchstart'/);
  assert.match(appSource, /gestureTarget\.addEventListener\('touchmove'/);
  assert.match(appSource, /animatedSurface\.classList\.add\('is-swipe-closing'\)/);
  assert.match(appSource, /requestAnimationFrame\(onBack\)/);
  assert.match(
    appSource,
    /installSwipeBackGesture\(\{[\s\S]*animatedSurface: financePanel[\s\S]*showMobileMainSection/,
  );
  assert.match(
    appSource,
    /document\.querySelectorAll\('\.finance-dialog'\)[\s\S]*installSwipeBackGesture/,
  );
  assert.match(stylesSource, /\.finance-dialog\.is-swipe-backing/);
  assert.match(stylesSource, /\.finance-panel\.is-swipe-closing/);
});

test('右滑返回會先清除位移狀態，再顯示底部快捷列所在的上一頁', () => {
  assert.match(
    appSource,
    /animationTimer = window\.setTimeout\(\(\) => \{\s*clearSurfaceState\(\);\s*resetTracking\(\);\s*window\.requestAnimationFrame\(onBack\);\s*\}, 180\);/,
  );
});

test('分析頁隱藏底部快捷列時保留固定定位圖層，避免 iOS 返回後浮在內容中央', () => {
  assert.match(
    stylesSource,
    /\.ledger-home\[data-mobile-view="analysis"\] > \.mobile-bottom-nav\s*\{[^}]*visibility:\s*hidden;[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s,
  );
  assert.doesNotMatch(
    stylesSource,
    /> \.top-bar,\s*\.ledger-home\[data-mobile-view="analysis"\] > \.mobile-bottom-nav\s*\{\s*display:\s*none !important;/,
  );
});

test('手機版在頁面頂端下拉可重新取得最新頁面與帳務資料', () => {
  assert.match(appSource, /class="mobile-pull-refresh"/);
  assert.match(appSource, /下拉更新/);
  assert.match(appSource, /touchstart/);
  assert.match(appSource, /touchmove/);
  assert.match(appSource, /touchend/);
  assert.match(appSource, /const finishPullRefresh = async \(\) => \{/);
  assert.match(
    appSource,
    /await renderLedger\(ledger, user, expenseAdapter, activeStartsOn\);/,
  );
  assert.doesNotMatch(appSource, /window\.location\.reload\(\)/);
  assert.match(stylesSource, /\.mobile-pull-refresh/);
});

test('快速記帳會依金額顯示常用歷史範本並一鍵帶入所有欄位', () => {
  assert.match(appSource, /buildExpenseTemplates/);
  assert.match(appSource, /findExpenseTemplates/);
  assert.match(appSource, /class="smart-suggestions"/);
  assert.match(appSource, /data-quick-template-index/);
  assert.match(appSource, /點一下自動帶入/);
  assert.match(stylesSource, /\.smart-suggestions/);
});

test('快速記帳金額可用加號連續加總並儲存計算結果', () => {
  assert.match(appSource, /class="expense-amount-control"/);
  assert.match(appSource, /data-action="append-amount-plus"/);
  assert.match(appSource, /id="expense-amount-result"/);
  assert.match(appSource, /parseAmountExpression\(expenseAmountInput\.value\)/);
  assert.match(appSource, /const amount = parseAmountExpression\(formData\.get\('amount'\)\)/);
  assert.match(stylesSource, /\.expense-amount-control/);
});

test('快速記帳時間每五分鐘更新，手動修改後不會被覆蓋', () => {
  assert.match(appSource, /const EXPENSE_TIME_REFRESH_INTERVAL = 5 \* 60 \* 1000;/);
  assert.match(appSource, /expenseOccurredAtInput\.addEventListener\('input',[\s\S]*expenseOccurredAtManuallyEdited = true;/);
  assert.match(
    appSource,
    /window\.setInterval\(\s*syncExpenseOccurredAt,\s*EXPENSE_TIME_REFRESH_INTERVAL,?\s*\)/,
  );
  assert.match(appSource, /if \(expenseOccurredAtManuallyEdited\) return;/);
  assert.match(appSource, /window\.clearInterval\(expenseTimeRefreshTimer\)/);
});

test('帳本畫面清理函式名稱涵蓋導覽與時間更新責任', () => {
  assert.match(appSource, /let cleanupLedgerView = \(\) => \{\};/);
  assert.match(appSource, /cleanupLedgerView = \(\) => \{/);
  assert.doesNotMatch(appSource, /mobileNavigationCleanup/);
});

test('上方可切換帳務月份並顯示與前一個月的開銷比較', () => {
  assert.match(appSource, /class="period-navigation"/);
  assert.match(appSource, /data-period-direction="previous"/);
  assert.match(appSource, /data-period-direction="next"/);
  assert.match(appSource, /class="period-comparison/);
  assert.match(appSource, /compareExpenseTotals/);
  assert.match(appSource, /較上月/);
  assert.match(stylesSource, /\.period-switcher/);
  assert.match(stylesSource, /\.period-comparison/);
});

test('上月無開銷維持原本黃綠色而不受分析新增狀態的紅色影響', () => {
  assert.match(
    stylesSource,
    /\.period-comparison\.comparison-new\s*\{[^}]*background:\s*#537832;[^}]*color:\s*#efff78;/,
  );
  assert.match(stylesSource, /\.comparison-table \.comparison-up,\s*\.comparison-table \.comparison-new/);
  assert.doesNotMatch(stylesSource, /(?:^|\n)\.comparison-up,\s*\n\.comparison-new/);
});

test('每筆固定開銷都能安全刪除且不移除既有歷史', () => {
  assert.match(appSource, /class="fixed-rule-row"/);
  assert.match(appSource, /data-action="delete-fixed-expense"/);
  assert.match(appSource, /刪除這筆固定開銷/);
  assert.match(appSource, /已產生的歷史紀錄會保留/);
  assert.match(appSource, /deleteFixedExpenseRule/);
});

test('固定開銷點開後可編輯所有欄位並儲存本期與未來設定', () => {
  assert.match(appSource, /class="fixed-edit-form"/);
  assert.match(appSource, /name="itemName"/);
  assert.match(appSource, /name="amount"/);
  assert.match(appSource, /name="scheduledDay"/);
  assert.match(appSource, /name="categoryId"/);
  assert.match(appSource, /name="paymentMethod"/);
  assert.match(appSource, /updateFixedExpenseRule/);
  assert.match(appSource, /syncFixedExpenseEntry/);
  assert.match(stylesSource, /\.fixed-edit-form/);
});

test('固定開銷可拖曳排序並選擇每月或每年指定月份產生', () => {
  assert.match(appSource, /data-action="drag-fixed-expense"/);
  assert.match(appSource, /reorderFixedExpenseRules/);
  assert.match(appSource, /name="recurrenceType"/);
  assert.match(appSource, /name="scheduledMonth"/);
  assert.match(appSource, /每年 \$\{rule\.scheduled_month\} 月/);
  assert.match(stylesSource, /\.fixed-rule-row\.is-dragging/);
  assert.match(stylesSource, /touch-action:\s*none/);
});

test('固定開銷拖曳會封鎖文字選取與 iOS 長按選單', () => {
  assert.match(
    appSource,
    /fixedRuleList\.addEventListener\('selectstart',[\s\S]*preventDefault\(\)/,
  );
  assert.match(
    appSource,
    /fixedRuleList\.addEventListener\('contextmenu',[\s\S]*preventDefault\(\)/,
  );
  assert.match(appSource, /document\.documentElement\.classList\.add\('is-reordering-fixed-expense'\)/);
  assert.match(appSource, /document\.getSelection\(\)\?\.removeAllRanges\(\)/);
  assert.match(
    stylesSource,
    /\.fixed-rule-sortable\s*\{[^}]*-webkit-user-select:\s*none;[^}]*user-select:\s*none;/,
  );
  assert.match(
    stylesSource,
    /\.fixed-rule-grip\s*\{[^}]*min-width:\s*40px;[^}]*touch-action:\s*none;/,
  );
  assert.match(stylesSource, /html\.is-reordering-fixed-expense[\s\S]*user-select:\s*none/);
});

test('每日一般開銷可開啟編輯視窗修改、刪除或複製', () => {
  assert.match(appSource, /data-action="open-expense-edit"/);
  assert.match(appSource, /class="expense-edit-form"/);
  assert.match(appSource, /data-action="duplicate-expense"/);
  assert.match(appSource, /updateExpenseEntry/);
  assert.match(stylesSource, /\.expense-edit-form/);
});

test('收入與固定開銷平時只顯示摘要，點擊後才開啟輸入或刪除視窗', () => {
  assert.match(appSource, /class="income-overview-card"/);
  assert.match(appSource, /本期收入合計/);
  assert.match(appSource, /薪資收入/);
  assert.match(appSource, /其他收入/);
  assert.match(appSource, /data-action="open-income-dialog"/);
  assert.match(appSource, /<dialog class="finance-dialog" id="income-dialog">/);
  assert.match(appSource, /data-action="open-fixed-rule-dialog"/);
  assert.match(appSource, /data-action="open-fixed-expense"/);
  assert.match(appSource, /<dialog class="finance-dialog fixed-detail-dialog"/);
  assert.match(stylesSource, /\.finance-dialog::backdrop/);
});

test('其他收入可在收入清單直接刪除', () => {
  assert.match(appSource, /data-action="delete-other-income"/);
  assert.match(appSource, /deleteOtherIncomeEntry/);
  assert.match(appSource, /確定刪除其他收入/);
  assert.match(stylesSource, /\.money-list-delete/);
});

test('儲存本期薪水時直接沿用為未來週期預設，不再顯示第二組薪水設定', () => {
  assert.doesNotMatch(appSource, /id="default-salary-form"/);
  assert.doesNotMatch(appSource, /name="defaultSalaryAmount"/);
  assert.match(appSource, /const updatedSalaryAmount = Number\(formData\.get\('salaryAmount'\)\)/);
  assert.match(appSource, /updateFinancialSettings\(\{[\s\S]*defaultSalaryAmount: updatedSalaryAmount/);
});

test('帳務管理可設定本期生活開銷上限，並在快速記帳區顯示每日剩餘預算', () => {
  assert.match(appSource, /name="livingExpenseLimitAmount"/);
  assert.match(appSource, /livingExpenseLimitAmount: parsedLivingExpenseLimit/);
  assert.match(appSource, /class="daily-living-budget/);
  assert.match(appSource, /calculateDailyLivingBudget\(/);
  assert.doesNotMatch(appSource, /reservedFixedAmount/);
  assert.match(appSource, /上限 \$\$\{formatAmount\(dailyLivingBudget\.limit\)\}（不含固定開銷）/);
  assert.match(stylesSource, /\.daily-living-budget/);
});

test('本期收入卡片會顯示本期生活開銷上限', () => {
  assert.match(appSource, /class="income-limit-row/);
  assert.match(appSource, /本期生活開銷上限（不含固定開銷）/);
  assert.match(appSource, /尚未設定/);
});

test('每日可花顯示在週期日期下方並縮窄卡片高度', () => {
  const periodIndex = appSource.indexOf('class="period-navigation"');
  const budgetIndex = appSource.indexOf('${dailyLivingBudgetMarkup}');
  const summaryIndex = appSource.indexOf('class="summary-panel"');
  assert.ok(periodIndex >= 0 && budgetIndex > periodIndex && budgetIndex < summaryIndex);
  assert.match(stylesSource, /\.daily-living-budget-panel/);
  assert.match(stylesSource, /\.daily-living-budget \{[\s\S]*padding: 8px 12px/);
  assert.match(stylesSource, /\.daily-living-budget-panel \{[\s\S]*order: -11;[\s\S]*padding: 0;/);
  assert.match(stylesSource, /\.daily-living-budget \{ width: 100%; \}/);
});

test('本月信用卡繳納顯示在收入與固定開銷之間，並使用上期實際帳單', () => {
  const incomeIndex = appSource.indexOf('class="income-overview-section"');
  const cardBillIndex = appSource.indexOf('class="card-bill-overview-section"');
  const fixedIndex = appSource.indexOf('class="fixed-overview-section"');

  assert.ok(incomeIndex >= 0 && incomeIndex < cardBillIndex && cardBillIndex < fixedIndex);
  assert.match(appSource, /本月信用卡繳納/);
  assert.match(appSource, /previous_card_bill_amount/);
  assert.match(appSource, /上期實際帳單/);
  assert.match(appSource, /未輸入，按 NT\$ 0 計入本期可存額/);
  assert.match(stylesSource, /\.credit-card-payment-card/);
});

test('近期紀錄按日折疊，關閉時顯示當日現金與信用卡合計', () => {
  assert.match(appSource, /groupExpenseEntriesByDay/);
  assert.match(appSource, /groupExpenseEntriesByDay\(suggestions, personalAmountsByEntryId\)/);
  assert.match(appSource, /class="day-expense-group"/);
  assert.match(appSource, /class="day-expense-summary"/);
  assert.match(appSource, /day\.cashTotal/);
  assert.match(appSource, /day\.creditCardTotal/);
  assert.match(appSource, /day\.total/);
  assert.match(appSource, /<small>總開銷<\/small>/);
  assert.match(appSource, /day\.entries\.map/);
  assert.match(stylesSource, /\.day-expense-summary/);
});

test('手機近期紀錄完整顯示日期且總開銷依門檻套用顏色', () => {
  assert.match(appSource, /dailyExpenseTotalTone/);
  assert.match(appSource, /total-\$\{dailyExpenseTotalTone\(day\.total\)\}/);
  assert.match(appSource, /day\.key\.replaceAll\('-', '\/'\)/);
  assert.match(stylesSource, /\.day-total\.total-white/);
  assert.match(stylesSource, /\.day-total\.total-green/);
  assert.match(stylesSource, /\.day-total\.total-blue/);
  assert.match(stylesSource, /\.day-total\.total-red/);
  assert.match(stylesSource, /grid-auto-rows: max-content/);
});

test('展開每日紀錄後，每筆開銷右側提供垃圾桶刪除按鈕', () => {
  assert.match(appSource, /class="expense-entry-delete"/);
  assert.match(appSource, /data-action="delete-expense"/);
  assert.match(appSource, /aria-label="刪除開銷/);
  assert.match(appSource, /deleteExpenseEntry/);
  assert.match(stylesSource, /\.expense-entry-delete/);
});

test('代墊只從開銷內頁設定，不在每次快速記帳後提示', () => {
  assert.match(appSource, /showExpenseSavedToast/);
  assert.match(appSource, /設為代墊/);
  assert.match(appSource, /class="advance-create-form"/);
  assert.doesNotMatch(appSource, /advanceButton\.textContent = '設為代墊'/);
  assert.match(appSource, /需要時可從開銷紀錄打開該筆帳目並設為代墊/);
  assert.doesNotMatch(appSource, /id="expense-form"[\s\S]{0,1600}name="debtorName"/);
});

test('待收代墊移至每期固定開銷上方，並可記錄部分收回', () => {
  const advanceIndex = appSource.indexOf('class="advance-overview-section"');
  const cardBillIndex = appSource.indexOf('class="card-bill-overview-section"');
  const fixedIndex = appSource.indexOf('class="fixed-overview-section"');
  assert.ok(advanceIndex >= 0 && cardBillIndex >= 0 && advanceIndex > cardBillIndex && advanceIndex < fixedIndex);
  assert.match(appSource, /全部待收/);
  assert.match(appSource, /class="advance-repayment-form"/);
  assert.match(appSource, /createAdvanceRepayment/);
  assert.match(appSource, /advancesVisibleInPeriod/);
  assert.match(stylesSource, /\.advance-overview-list/);
});

test('既有代墊可修改對象、金額與預計收回日期', () => {
  assert.match(appSource, /class="advance-edit-form"/);
  assert.match(appSource, /updateExpenseAdvance/);
  assert.match(appSource, /儲存代墊變更/);
  assert.match(appSource, /data-minimum-amount/);
  assert.match(stylesSource, /\.advance-edit-form/);
});

test('從共同消費切換到代墊明細時等待母彈窗完整關閉，避免殘留遮罩鎖住介面', () => {
  const advanceDialogHandler = appSource.slice(
    appSource.indexOf("document.querySelectorAll('[data-action=\"open-advance-dialog\"]')"),
    appSource.indexOf("document.querySelectorAll('.advance-create-form')"),
  );

  assert.match(advanceDialogHandler, /switchDialog\(parentDialog, button\.dataset\.dialogId\)/);
  assert.doesNotMatch(
    advanceDialogHandler,
    /parentDialog\.close\(\);\s*openDialog\(button\.dataset\.dialogId\)/,
  );
});

test('設定儲存重繪後仍留在設定內頁與原本展開的區塊', () => {
  assert.match(appSource, /const existingSettingsDialog = app\.querySelector\('#ledger-settings-dialog'\)/);
  assert.match(appSource, /const shouldReopenSettingsDialog = existingSettingsDialog\?\.open === true/);
  assert.match(appSource, /data-settings-section="merchant"/);
  assert.match(appSource, /if \(shouldReopenSettingsDialog\)[\s\S]*openDialog\('ledger-settings-dialog'\)/);
});
