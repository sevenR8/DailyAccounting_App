const jsonHeaders = (accessToken, anonKey) => ({
  apikey: anonKey,
  Authorization: `Bearer ${accessToken}`,
  'Content-Type': 'application/json',
});

const networkUnavailableError = (cause) => new Error(
  '目前無法連線，請確認網路後再試一次。',
  { cause },
);

const authenticationExpiredError = () => new Error('登入已失效，請重新登入。');

export class SupabaseConnection {
  constructor({
    supabaseUrl,
    supabaseAnonKey,
    accessToken,
    accessTokenProvider = null,
    fetchImpl = fetch,
  }) {
    this.supabaseUrl = supabaseUrl.replace(/\/$/, '');
    this.supabaseAnonKey = supabaseAnonKey;
    this.accessToken = accessToken;
    this.accessTokenProvider = accessTokenProvider;
    this.fetchImpl = fetchImpl;
  }

  async resolveAccessToken(forceRefresh = false) {
    if (!this.accessTokenProvider) return this.accessToken;

    let accessToken;
    try {
      accessToken = await this.accessTokenProvider({ forceRefresh });
    } catch (error) {
      throw networkUnavailableError(error);
    }

    if (accessToken) this.accessToken = accessToken;
    return accessToken;
  }

  async fetchWithAccessToken(path, options, accessToken) {
    try {
      return await this.fetchImpl.call(globalThis, `${this.supabaseUrl}${path}`, {
        ...options,
        headers: { ...jsonHeaders(accessToken, this.supabaseAnonKey), ...options.headers },
      });
    } catch (error) {
      throw networkUnavailableError(error);
    }
  }

  async request(path, options = {}) {
    const accessToken = await this.resolveAccessToken(false);
    if (!accessToken) throw authenticationExpiredError();

    const response = await this.fetchWithAccessToken(path, options, accessToken);
    if (response.status !== 401) return response;
    if (!this.accessTokenProvider) throw authenticationExpiredError();

    const refreshedAccessToken = await this.resolveAccessToken(true);
    if (!refreshedAccessToken) throw authenticationExpiredError();

    const retriedResponse = await this.fetchWithAccessToken(path, options, refreshedAccessToken);
    if (retriedResponse.status === 401) throw authenticationExpiredError();
    return retriedResponse;
  }

  async getUser() {
    const response = await this.request('/auth/v1/user');
    if (!response.ok) {
      throw new Error('登入已失效，請重新使用登入連結或 Google 登入。');
    }

    return response.json();
  }

  async provisionPersonalLedger(displayName) {
    const response = await this.request('/rest/v1/rpc/provision_personal_ledger', {
      method: 'POST',
      body: JSON.stringify({ p_display_name: displayName || null }),
    });

    if (!response.ok) {
      throw new Error('無法建立帳本，請確認 Supabase 設定與登入狀態。');
    }

    return response.json();
  }
}

export class SupabaseLedgerAdapter {
  constructor(connection) {
    this.connection = connection;
    this.fixedExpenseSchedulingSupported = null;
    this.expenseAnalysisSettingsSupported = null;
    this.expenseAdvancesSupported = null;
    this.expenseDetailsSupported = null;
    this.expenseDailyAverageSupported = null;
    this.expenseReimbursementSupported = null;
    this.travelReimbursementSupported = null;
  }

  async findPersonalLedger(userId) {
    const analysisParameters = new URLSearchParams({
      select: 'id,name,personal_owner_id,ledger_members(user_id,role),categories(id,name,is_default,analysis_nature,retired_at,created_at)',
      personal_owner_id: `eq.${userId}`,
      limit: '1',
    });
    let response = await this.connection.request(`/rest/v1/ledgers?${analysisParameters}`);
    this.expenseAnalysisSettingsSupported = response.ok;

    if (!response.ok) {
      const legacyParameters = new URLSearchParams({
        select: 'id,name,personal_owner_id,ledger_members(user_id,role),categories(id,name,is_default,retired_at,created_at)',
        personal_owner_id: `eq.${userId}`,
        limit: '1',
      });
      response = await this.connection.request(`/rest/v1/ledgers?${legacyParameters}`);
    }

    if (!response.ok) {
      throw new Error('無法讀取既有帳本，請確認 Supabase 設定與登入狀態。');
    }

    const [ledger] = await response.json();
    if (!ledger) return null;

    return {
      id: ledger.id,
      ownerId: ledger.personal_owner_id,
      name: ledger.name,
      members: ledger.ledger_members.map((member) => ({
        userId: member.user_id,
        role: member.role,
      })),
      categories: ledger.categories
        .sort((left, right) => left.created_at.localeCompare(right.created_at))
        .map((category) => ({
          id: category.id,
          name: category.name,
          isDefault: category.is_default === true,
          analysisNature: category.analysis_nature
            ?? (category.name === '娛樂' ? 'pleasure' : 'maintenance'),
          retiredAt: category.retired_at,
        })),
    };
  }

  async createPersonalLedger({ displayName }) {
    const ledger = await this.connection.provisionPersonalLedger(displayName);
    return {
      ...ledger,
      categories: (ledger.categories ?? []).map((category) => ({
        ...category,
        isDefault: category.isDefault ?? true,
        analysisNature: category.analysisNature
          ?? (category.name === '娛樂' ? 'pleasure' : 'maintenance'),
      })),
    };
  }

  async createCategory({ ledgerId, name, analysisNature = 'maintenance' }) {
    const body = {
      ledger_id: ledgerId,
      name,
      is_default: false,
    };
    if (this.expenseAnalysisSettingsSupported === true) {
      body.analysis_nature = analysisNature;
    }
    const response = await this.connection.request('/rest/v1/categories', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('無法新增分類，請確認名稱沒有重複。');
    const [category] = await response.json();
    return {
      id: category.id,
      name: category.name,
      isDefault: category.is_default === true,
      analysisNature: category.analysis_nature
        ?? (category.name === '娛樂' ? 'pleasure' : 'maintenance'),
      retiredAt: category.retired_at,
    };
  }

  async updateCategory({ ledgerId, categoryId, name, retiredAt, analysisNature }) {
    const parameters = new URLSearchParams({
      id: `eq.${categoryId}`,
      ledger_id: `eq.${ledgerId}`,
    });
    const body = { name, retired_at: retiredAt };
    if (analysisNature && this.expenseAnalysisSettingsSupported === true) {
      body.analysis_nature = analysisNature;
    }
    const response = await this.connection.request(`/rest/v1/categories?${parameters}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('無法更新分類，請確認名稱沒有重複。');
    const [category] = await response.json();
    return {
      id: category.id,
      name: category.name,
      isDefault: category.is_default === true,
      analysisNature: category.analysis_nature
        ?? analysisNature
        ?? (category.name === '娛樂' ? 'pleasure' : 'maintenance'),
      retiredAt: category.retired_at,
    };
  }

  async deleteCategory({ ledgerId, categoryId, replacementCategoryId = null }) {
    if (replacementCategoryId) {
      const response = await this.connection.request('/rest/v1/rpc/delete_custom_category', {
        method: 'POST',
        body: JSON.stringify({
          p_ledger_id: ledgerId,
          p_category_id: categoryId,
          p_replacement_category_id: replacementCategoryId,
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (error.code === 'PGRST202' || response.status === 404) {
          throw new Error('請先在 Supabase SQL Editor 執行 supabase-0015-delete-custom-category.sql，再刪除已使用的分類。');
        }
        if (error.message?.includes('invalid_replacement_category')) {
          throw new Error('替代分類無效，請重新選擇仍在使用的分類。');
        }
        throw new Error('無法移轉並刪除分類，請稍後再試一次。');
      }
      return response.json();
    }
    const parameters = new URLSearchParams({
      id: `eq.${categoryId}`,
      ledger_id: `eq.${ledgerId}`,
      is_default: 'eq.false',
      select: 'id',
    });
    const response = await this.connection.request(`/rest/v1/categories?${parameters}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (error.message?.includes('category_has_expense_history') || error.code === '23503') {
        const inUseError = new Error('此分類已有記帳或固定開銷，請選擇要轉入的分類。');
        inUseError.code = 'CATEGORY_IN_USE';
        throw inUseError;
      }
      throw new Error('無法刪除分類，請稍後再試一次。');
    }
    const deleted = await response.json();
    if (!Array.isArray(deleted) || deleted.length !== 1) {
      throw new Error('找不到可刪除的自訂分類，請重新整理後再試。');
    }
  }

  async listExpenseEntries(ledgerId) {
    const parameters = new URLSearchParams({
      select: 'id,category_id,item_name,item_detail,include_in_daily_average,is_reimbursement,amount,payment_method,occurred_at,is_fixed,created_at',
      ledger_id: `eq.${ledgerId}`,
      order: 'occurred_at.desc',
      limit: '1000',
    });
    let response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`);
    if (!response.ok) {
      this.expenseReimbursementSupported = false;
      const compatibilityParameters = new URLSearchParams({
        select: 'id,category_id,item_name,item_detail,include_in_daily_average,amount,payment_method,occurred_at,is_fixed,created_at',
        ledger_id: `eq.${ledgerId}`,
        order: 'occurred_at.desc',
        limit: '1000',
      });
      response = await this.connection.request(`/rest/v1/expense_entries?${compatibilityParameters}`);
      if (response.ok) {
        this.expenseDetailsSupported = true;
        this.expenseDailyAverageSupported = true;
      } else {
        this.expenseDetailsSupported = false;
        this.expenseDailyAverageSupported = false;
        const legacyParameters = new URLSearchParams({
          select: 'id,category_id,item_name,amount,payment_method,occurred_at,is_fixed,created_at',
          ledger_id: `eq.${ledgerId}`,
          order: 'occurred_at.desc',
          limit: '1000',
        });
        response = await this.connection.request(`/rest/v1/expense_entries?${legacyParameters}`);
      }
    } else {
      this.expenseDetailsSupported = true;
      this.expenseDailyAverageSupported = true;
      this.expenseReimbursementSupported = true;
    }
    if (!response.ok) throw new Error('無法讀取開銷紀錄，請稍後再試一次。');
    return response.json();
  }

  async searchExpenseEntries({ ledgerId, keyword, limit = 100 }) {
    const searchTerm = String(keyword ?? '').trim();
    if (!searchTerm) return [];

    const escapedSearchTerm = searchTerm.replace(/([\\%_*])/g, '\\$1');
    const quotedPattern = `"*${escapedSearchTerm.replace(/([\\"])/g, '\\$1')}*"`;
    const normalizedLimit = Math.min(Math.max(Number(limit) || 100, 1), 1000);
    const buildParameters = (select, includeDetails = true) => {
      const parameters = new URLSearchParams({
        select,
        ledger_id: `eq.${ledgerId}`,
        order: 'occurred_at.desc',
        limit: String(normalizedLimit),
      });
      if (includeDetails) {
        parameters.set('or', `(item_name.ilike.${quotedPattern},item_detail.ilike.${quotedPattern})`);
      } else {
        parameters.set('item_name', `ilike.*${escapedSearchTerm}*`);
      }
      return parameters;
    };
    let response = await this.connection.request(
      `/rest/v1/expense_entries?${buildParameters('id,category_id,item_name,item_detail,include_in_daily_average,is_reimbursement,amount,payment_method,occurred_at,is_fixed,created_at')}`,
    );
    if (!response.ok) {
      this.expenseReimbursementSupported = false;
      response = await this.connection.request(
        `/rest/v1/expense_entries?${buildParameters('id,category_id,item_name,item_detail,include_in_daily_average,amount,payment_method,occurred_at,is_fixed,created_at')}`,
      );
      if (response.ok) {
        this.expenseDetailsSupported = true;
        this.expenseDailyAverageSupported = true;
      } else {
        this.expenseDetailsSupported = false;
        this.expenseDailyAverageSupported = false;
        response = await this.connection.request(
          `/rest/v1/expense_entries?${buildParameters('id,category_id,item_name,amount,payment_method,occurred_at,is_fixed,created_at', false)}`,
        );
      }
    } else {
      this.expenseDetailsSupported = true;
      this.expenseDailyAverageSupported = true;
      this.expenseReimbursementSupported = true;
    }
    if (!response.ok) throw new Error('無法搜尋開銷紀錄，請稍後再試一次。');
    return response.json();
  }

  async listExpenseEntriesForRange({ ledgerId, startsOn, endsOn }) {
    const endExclusive = new Date(`${endsOn}T00:00:00Z`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const parameters = new URLSearchParams({
      select: 'id,category_id,item_name,item_detail,include_in_daily_average,is_reimbursement,amount,payment_method,occurred_at,is_fixed,created_at',
      ledger_id: `eq.${ledgerId}`,
      order: 'occurred_at.desc',
    });
    parameters.append('occurred_at', `gte.${startsOn}T00:00:00+08:00`);
    parameters.append(
      'occurred_at',
      `lt.${endExclusive.toISOString().slice(0, 10)}T00:00:00+08:00`,
    );
    let response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`);
    if (!response.ok) {
      this.expenseReimbursementSupported = false;
      const compatibilityParameters = new URLSearchParams({
        select: 'id,category_id,item_name,item_detail,include_in_daily_average,amount,payment_method,occurred_at,is_fixed,created_at',
        ledger_id: `eq.${ledgerId}`,
        order: 'occurred_at.desc',
      });
      compatibilityParameters.append('occurred_at', `gte.${startsOn}T00:00:00+08:00`);
      compatibilityParameters.append(
        'occurred_at',
        `lt.${endExclusive.toISOString().slice(0, 10)}T00:00:00+08:00`,
      );
      response = await this.connection.request(`/rest/v1/expense_entries?${compatibilityParameters}`);
      if (response.ok) {
        this.expenseDetailsSupported = true;
        this.expenseDailyAverageSupported = true;
      } else {
        this.expenseDetailsSupported = false;
        this.expenseDailyAverageSupported = false;
        const legacyParameters = new URLSearchParams({
          select: 'id,category_id,item_name,amount,payment_method,occurred_at,is_fixed,created_at',
          ledger_id: `eq.${ledgerId}`,
          order: 'occurred_at.desc',
        });
        legacyParameters.append('occurred_at', `gte.${startsOn}T00:00:00+08:00`);
        legacyParameters.append(
          'occurred_at',
          `lt.${endExclusive.toISOString().slice(0, 10)}T00:00:00+08:00`,
        );
        response = await this.connection.request(`/rest/v1/expense_entries?${legacyParameters}`);
      }
    } else {
      this.expenseDetailsSupported = true;
      this.expenseDailyAverageSupported = true;
      this.expenseReimbursementSupported = true;
    }
    if (!response.ok) throw new Error('無法讀取分析期間的開銷紀錄。');
    return response.json();
  }

  async createExpenseEntry({
    ledgerId,
    categoryId,
    itemName,
    itemDetail = '',
    includeInDailyAverage = true,
    isReimbursement = false,
    amount,
    paymentMethod,
    occurredAt,
  }) {
    const body = {
      ledger_id: ledgerId,
      category_id: categoryId,
      item_name: itemName,
      amount,
      payment_method: paymentMethod,
      occurred_at: occurredAt,
    };
    if (this.expenseDetailsSupported === true) body.item_detail = itemDetail || null;
    if (this.expenseDailyAverageSupported === true) body.include_in_daily_average = includeInDailyAverage !== false;
    if (this.expenseReimbursementSupported === true) body.is_reimbursement = isReimbursement === true;
    const response = await this.connection.request('/rest/v1/expense_entries', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error('無法儲存這筆開銷，請確認網路後再試一次。');
    }
    const [entry] = await response.json();
    return entry;
  }

  async updateExpenseEntry({
    ledgerId,
    entryId,
    categoryId,
    itemName,
    itemDetail = '',
    includeInDailyAverage = true,
    isReimbursement = false,
    amount,
    paymentMethod,
    occurredAt,
  }) {
    const parameters = new URLSearchParams({
      id: `eq.${entryId}`,
      ledger_id: `eq.${ledgerId}`,
      is_fixed: 'eq.false',
    });
    const body = {
      category_id: categoryId,
      item_name: itemName,
      amount,
      payment_method: paymentMethod,
      occurred_at: occurredAt,
    };
    if (this.expenseDetailsSupported === true) body.item_detail = itemDetail || null;
    if (this.expenseDailyAverageSupported === true) body.include_in_daily_average = includeInDailyAverage !== false;
    if (this.expenseReimbursementSupported === true) body.is_reimbursement = isReimbursement === true;
    const response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error('無法更新這筆開銷，請確認網路後再試一次。');
    }
    const [entry] = await response.json();
    return entry;
  }

  async deleteExpenseEntry({ ledgerId, entryId }) {
    const parameters = new URLSearchParams({
      id: `eq.${entryId}`,
      ledger_id: `eq.${ledgerId}`,
    });
    const response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) {
      throw new Error('無法刪除這筆開銷，請確認網路後再試一次。');
    }
  }

  async listTravelTrips(ledgerId) {
    const query = new URLSearchParams({
      select: 'id,ledger_id,name,starts_on,ends_on,currency_code,budget_amount,exchanged_cash_amount,cash_cost_twd,reference_rate_twd,reference_rate_updated_at,created_by',
      ledger_id: `eq.${ledgerId}`,
      order: 'starts_on.desc',
    });
    const response = await this.connection.request(`/rest/v1/travel_trips?${query}`);
    if (!response.ok) throw new Error('出國模式尚未啟用，請先執行 supabase-0017-travel-mode.sql。');
    return response.json();
  }

  async createTravelTrip({ ledgerId, name, startsOn, endsOn, currencyCode, budgetAmount,
    exchangedCashAmount, cashCostTwd, referenceRateTwd = null, referenceRateUpdatedAt = null }) {
    const response = await this.connection.request('/rest/v1/travel_trips', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        ledger_id: ledgerId, name, starts_on: startsOn, ends_on: endsOn,
        currency_code: currencyCode, budget_amount: budgetAmount,
        exchanged_cash_amount: exchangedCashAmount, cash_cost_twd: cashCostTwd,
        reference_rate_twd: referenceRateTwd,
        reference_rate_updated_at: referenceRateUpdatedAt,
      }),
    });
    if (!response.ok) throw new Error('無法建立旅程，請確認日期、扣打與網路連線。');
    const [trip] = await response.json();
    return trip;
  }

  async updateTravelTrip({ ledgerId, tripId, name, startsOn, endsOn, currencyCode,
    budgetAmount, exchangedCashAmount, cashCostTwd,
    referenceRateTwd = null, referenceRateUpdatedAt = null }) {
    const query = new URLSearchParams({ id: `eq.${tripId}`, ledger_id: `eq.${ledgerId}` });
    const response = await this.connection.request(`/rest/v1/travel_trips?${query}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        name, starts_on: startsOn, ends_on: endsOn, currency_code: currencyCode,
        budget_amount: budgetAmount, exchanged_cash_amount: exchangedCashAmount,
        cash_cost_twd: cashCostTwd, reference_rate_twd: referenceRateTwd,
        reference_rate_updated_at: referenceRateUpdatedAt,
      }),
    });
    if (!response.ok) throw new Error('無法更新旅程設定，請確認已有記帳的日期仍在旅程內。');
    const [trip] = await response.json();
    if (!trip) throw new Error('找不到可修改的旅程。');
    return trip;
  }

  async updateTravelTripRate({ ledgerId, tripId, rate, updatedAt }) {
    const query = new URLSearchParams({ id: `eq.${tripId}`, ledger_id: `eq.${ledgerId}` });
    const response = await this.connection.request(`/rest/v1/travel_trips?${query}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        reference_rate_twd: rate, reference_rate_updated_at: updatedAt,
      }),
    });
    if (!response.ok) throw new Error('無法同步旅遊參考匯率。');
    const [trip] = await response.json();
    return trip;
  }

  async deleteTravelTrip({ ledgerId, tripId }) {
    const query = new URLSearchParams({ id: `eq.${tripId}`, ledger_id: `eq.${ledgerId}` });
    const response = await this.connection.request(`/rest/v1/travel_trips?${query}`, {
      method: 'DELETE', headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) throw new Error('無法刪除旅程。');
    const deleted = await response.json();
    if (deleted.length !== 1) throw new Error('找不到可刪除的旅程。');
  }

  async listTravelExpenses({ ledgerId, tripId }) {
    const baseColumns = 'id,trip_id,ledger_id,item_name,item_detail,category_name,amount,payment_method,occurred_at_local,recorder_member_id';
    const query = new URLSearchParams({
      select: `${baseColumns},is_reimbursement`,
      ledger_id: `eq.${ledgerId}`, trip_id: `eq.${tripId}`,
      order: 'occurred_at_local.desc',
    });
    let response = await this.connection.request(`/rest/v1/travel_expense_entries?${query}`);
    const legacySchema = !response.ok && response.status === 400;
    if (legacySchema) {
      query.set('select', baseColumns);
      response = await this.connection.request(`/rest/v1/travel_expense_entries?${query}`);
    }
    if (!response.ok) throw new Error('無法讀取旅遊開銷。');
    this.travelReimbursementSupported = !legacySchema;
    return (await response.json()).map((entry) => ({
      ...entry, is_reimbursement: entry.is_reimbursement === true,
    }));
  }

  async createTravelExpense({ ledgerId, tripId, itemName, itemDetail = '', categoryName,
    amount, paymentMethod, occurredAtLocal, isReimbursement = false }) {
    if (isReimbursement && this.travelReimbursementSupported === false) {
      throw new Error('旅遊收回款尚未啟用，請先執行 supabase-0018-travel-reimbursements.sql。');
    }
    const body = {
      ledger_id: ledgerId, trip_id: tripId, item_name: itemName,
      item_detail: itemDetail || null, category_name: categoryName,
      amount, payment_method: paymentMethod, occurred_at_local: occurredAtLocal,
    };
    if (this.travelReimbursementSupported !== false) {
      body.is_reimbursement = isReimbursement;
    }
    const response = await this.connection.request('/rest/v1/travel_expense_entries', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok && isReimbursement) {
      throw new Error('無法儲存旅遊收回款，請確認已執行 supabase-0018-travel-reimbursements.sql。');
    }
    if (!response.ok) throw new Error('無法儲存旅遊開銷，日期須在旅程期間內。');
    const [entry] = await response.json();
    return { ...entry, is_reimbursement: entry.is_reimbursement === true };
  }

  async updateTravelExpense({ ledgerId, tripId, entryId, itemName, itemDetail = '',
    categoryName, amount, paymentMethod, occurredAtLocal, isReimbursement = false }) {
    if (isReimbursement && this.travelReimbursementSupported === false) {
      throw new Error('旅遊收回款尚未啟用，請先執行 supabase-0018-travel-reimbursements.sql。');
    }
    const query = new URLSearchParams({
      id: `eq.${entryId}`, ledger_id: `eq.${ledgerId}`, trip_id: `eq.${tripId}`,
    });
    const body = {
      item_name: itemName, item_detail: itemDetail || null,
      category_name: categoryName, amount, payment_method: paymentMethod,
      occurred_at_local: occurredAtLocal,
    };
    if (this.travelReimbursementSupported !== false) {
      body.is_reimbursement = isReimbursement;
    }
    const response = await this.connection.request(`/rest/v1/travel_expense_entries?${query}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok && isReimbursement) {
      throw new Error('無法更新旅遊收回款，請確認已執行 supabase-0018-travel-reimbursements.sql。');
    }
    if (!response.ok) throw new Error('無法更新旅遊開銷，日期須在旅程期間內。');
    const [entry] = await response.json();
    if (!entry) throw new Error('找不到可修改的旅遊開銷。');
    return { ...entry, is_reimbursement: entry.is_reimbursement === true };
  }

  async deleteTravelExpense({ ledgerId, tripId, entryId }) {
    const query = new URLSearchParams({
      id: `eq.${entryId}`, ledger_id: `eq.${ledgerId}`, trip_id: `eq.${tripId}`,
    });
    const response = await this.connection.request(`/rest/v1/travel_expense_entries?${query}`, {
      method: 'DELETE', headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) throw new Error('無法刪除旅遊開銷。');
    const deleted = await response.json();
    if (deleted.length !== 1) throw new Error('找不到可刪除的旅遊開銷。');
  }

  async listExpenseAdvances(ledgerId) {
    const parameters = new URLSearchParams({
      select: 'id,expense_entry_id,debtor_name,amount,expected_on,created_at,expense_entries(id,category_id,item_name,amount,payment_method,occurred_at),advance_repayments(id,amount,receipt_method,received_at,created_at)',
      ledger_id: `eq.${ledgerId}`,
      order: 'created_at.desc',
    });
    const response = await this.connection.request(`/rest/v1/expense_advances?${parameters}`);
    if (!response.ok) {
      this.expenseAdvancesSupported = false;
      return [];
    }
    this.expenseAdvancesSupported = true;
    const advances = await response.json();
    return advances.map((advance) => ({
      id: advance.id,
      expenseEntryId: advance.expense_entry_id,
      debtorName: advance.debtor_name,
      amount: advance.amount,
      expectedOn: advance.expected_on,
      createdAt: advance.created_at,
      expense: advance.expense_entries,
      repayments: (advance.advance_repayments ?? [])
        .sort((left, right) => right.received_at.localeCompare(left.received_at))
        .map((repayment) => ({
          id: repayment.id,
          amount: repayment.amount,
          receiptMethod: repayment.receipt_method,
          receivedAt: repayment.received_at,
          createdAt: repayment.created_at,
        })),
    }));
  }

  async createExpenseAdvance({ ledgerId, expenseEntryId, debtorName, amount, expectedOn }) {
    const response = await this.connection.request('/rest/v1/rpc/save_expense_advance', {
      method: 'POST',
      body: JSON.stringify({
        p_ledger_id: ledgerId,
        p_expense_entry_id: expenseEntryId,
        p_debtor_name: debtorName,
        p_amount: amount,
        p_expected_on: expectedOn || null,
      }),
    });
    if (!response.ok) throw new Error('無法設定這筆代墊，請確認代墊金額沒有超過開銷。');
    return response.json();
  }

  async updateExpenseAdvance({ ledgerId, advanceId, debtorName, amount, expectedOn }) {
    const response = await this.connection.request('/rest/v1/rpc/update_expense_advance', {
      method: 'POST',
      body: JSON.stringify({
        p_ledger_id: ledgerId,
        p_advance_id: advanceId,
        p_debtor_name: debtorName,
        p_amount: amount,
        p_expected_on: expectedOn || null,
      }),
    });
    if (!response.ok) {
      throw new Error('無法修改這筆代墊；金額不可低於已收回金額，也不可超過原開銷。');
    }
    return response.json();
  }

  async createAdvanceRepayment({
    ledgerId,
    advanceId,
    amount,
    receiptMethod,
    receivedAt,
  }) {
    const response = await this.connection.request('/rest/v1/rpc/record_advance_repayment', {
      method: 'POST',
      body: JSON.stringify({
        p_ledger_id: ledgerId,
        p_advance_id: advanceId,
        p_amount: amount,
        p_receipt_method: receiptMethod,
        p_received_at: receivedAt,
      }),
    });
    if (!response.ok) throw new Error('無法儲存代墊收回，請確認金額沒有超過待收額。');
    return response.json();
  }

  async ensureCurrentAccountingPeriod(ledgerId) {
    const response = await this.connection.request('/rest/v1/rpc/ensure_current_accounting_period', {
      method: 'POST',
      body: JSON.stringify({ p_ledger_id: ledgerId }),
    });
    if (!response.ok) {
      throw new Error('financial_overview_migration_required');
    }
    return response.json();
  }

  async getAccountingPeriod({ ledgerId, startsOn }) {
    const parameters = new URLSearchParams({
      select: 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_investment_amount,previous_card_bill_zero_confirmed,living_expense_limit_amount',
      ledger_id: `eq.${ledgerId}`,
      starts_on: `eq.${startsOn}`,
      limit: '1',
    });
    let response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    if (!response.ok) {
      parameters.set('select', 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_bill_zero_confirmed,living_expense_limit_amount');
      response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    }
    if (!response.ok) {
      parameters.set('select', 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_bill_zero_confirmed');
      response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    }
    if (!response.ok) throw new Error('無法讀取指定帳務週期。');
    const [period] = await response.json();
    return period ?? null;
  }

  async getPreviousAccountingPeriod({ ledgerId, startsOn }) {
    const parameters = new URLSearchParams({
      select: 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_investment_amount,previous_card_bill_zero_confirmed,living_expense_limit_amount',
      ledger_id: `eq.${ledgerId}`,
      starts_on: `lt.${startsOn}`,
      order: 'starts_on.desc',
      limit: '1',
    });
    let response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    if (!response.ok) {
      parameters.set('select', 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_bill_zero_confirmed,living_expense_limit_amount');
      response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    }
    if (!response.ok) {
      parameters.set('select', 'ledger_id,starts_on,ends_on,salary_amount,previous_card_bill_amount,previous_card_bill_zero_confirmed');
      response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    }
    if (!response.ok) throw new Error('無法讀取前一期帳務週期。');
    const [period] = await response.json();
    return period ?? null;
  }

  async listAccountingPeriods({ ledgerId }) {
    const parameters = new URLSearchParams({
      select: 'ledger_id,starts_on,ends_on,salary_amount',
      ledger_id: `eq.${ledgerId}`,
      order: 'starts_on.asc',
    });
    const response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`);
    if (!response.ok) throw new Error('無法讀取薪資紀錄。');
    return response.json();
  }

  async listMerchantGroups(ledgerId) {
    const parameters = new URLSearchParams({
      select: 'id,name,group_type,auto_credit_card,retired_at,created_at,merchant_aliases(id,alias,created_at)',
      ledger_id: `eq.${ledgerId}`,
      retired_at: 'is.null',
      order: 'group_type.asc,created_at.asc',
    });
    const response = await this.connection.request(`/rest/v1/merchant_groups?${parameters}`);
    if (!response.ok) {
      this.expenseAnalysisSettingsSupported = false;
      return [];
    }
    this.expenseAnalysisSettingsSupported = true;
    const groups = await response.json();
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      groupType: group.group_type,
      autoCreditCard: group.auto_credit_card === true,
      retiredAt: group.retired_at,
      aliases: (group.merchant_aliases ?? [])
        .sort((left, right) => left.created_at.localeCompare(right.created_at))
        .map((alias) => alias.alias),
    }));
  }

  async saveMerchantGroup({ ledgerId, groupId = null, name, groupType, autoCreditCard = false, aliases }) {
    const response = await this.connection.request('/rest/v1/rpc/save_merchant_group', {
      method: 'POST',
      body: JSON.stringify({
        p_ledger_id: ledgerId,
        p_group_id: groupId,
        p_name: name,
        p_group_type: groupType,
        p_auto_credit_card: autoCreditCard,
        p_aliases: aliases,
      }),
    });
    if (!response.ok) throw new Error('無法儲存店家與別名，請確認名稱沒有重複。');
    return response.json();
  }

  async retireMerchantGroup({ ledgerId, groupId, retiredAt }) {
    const response = await this.connection.request('/rest/v1/rpc/retire_merchant_group', {
      method: 'POST',
      body: JSON.stringify({
        p_ledger_id: ledgerId,
        p_group_id: groupId,
        p_retired_at: retiredAt,
      }),
    });
    if (!response.ok) throw new Error('無法停用店家規則，請稍後再試一次。');
  }

  async getFinancialSettings(ledgerId) {
    const parametersFor = (select) => new URLSearchParams({
      select,
      ledger_id: `eq.${ledgerId}`,
      limit: '1',
    });
    let response = await this.connection.request(`/rest/v1/ledger_financial_settings?${parametersFor(
      'ledger_id,cycle_start_day,default_salary_amount,quick_entry_enabled,country_living_cost_baselines,annual_cycle_start_month,annual_expected_bonus_amount,annual_expected_dividend_amount',
    )}`);
    let countryBaselinesSupported = true;
    let annualForecastSupported = true;
    if (!response.ok) {
      response = await this.connection.request(`/rest/v1/ledger_financial_settings?${parametersFor(
        'ledger_id,cycle_start_day,default_salary_amount,quick_entry_enabled,country_living_cost_baselines',
      )}`);
      annualForecastSupported = false;
    }
    if (!response.ok) {
      response = await this.connection.request(`/rest/v1/ledger_financial_settings?${parametersFor(
        'ledger_id,cycle_start_day,default_salary_amount,quick_entry_enabled',
      )}`);
      countryBaselinesSupported = false;
    }
    if (!response.ok) throw new Error('無法讀取帳務設定。');
    const [settings] = await response.json();
    return settings ? {
      ...settings,
      annual_cycle_start_month: Number(settings.annual_cycle_start_month) || 1,
      annual_expected_bonus_amount: Number(settings.annual_expected_bonus_amount) || 0,
      annual_expected_dividend_amount: Number(settings.annual_expected_dividend_amount) || 0,
      countryBaselinesSupported,
      annualForecastSupported,
    } : settings;
  }

  async updateFinancialSettings({
    ledgerId,
    cycleStartDay,
    defaultSalaryAmount,
    countryLivingCostBaselines,
    annualCycleStartMonth,
    annualExpectedBonusAmount,
    annualExpectedDividendAmount,
  }) {
    const payload = { ledger_id: ledgerId };
    if (cycleStartDay !== undefined) payload.cycle_start_day = cycleStartDay;
    if (defaultSalaryAmount !== undefined) payload.default_salary_amount = defaultSalaryAmount;
    if (countryLivingCostBaselines !== undefined) {
      payload.country_living_cost_baselines = countryLivingCostBaselines;
    }
    if (annualCycleStartMonth !== undefined) {
      payload.annual_cycle_start_month = annualCycleStartMonth;
    }
    if (annualExpectedBonusAmount !== undefined) {
      payload.annual_expected_bonus_amount = annualExpectedBonusAmount;
    }
    if (annualExpectedDividendAmount !== undefined) {
      payload.annual_expected_dividend_amount = annualExpectedDividendAmount;
    }
    const response = await this.connection.request('/rest/v1/ledger_financial_settings', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      if (annualCycleStartMonth !== undefined
        || annualExpectedBonusAmount !== undefined
        || annualExpectedDividendAmount !== undefined) {
        throw new Error('年度預估設定尚未啟用，請先執行 supabase-0011-annual-financial-forecast.sql。');
      }
      throw new Error('無法儲存帳務設定。');
    }
    const [settings] = await response.json();
    return settings;
  }

  async updateAccountingPeriod({
    ledgerId,
    startsOn,
    endsOn,
    salaryAmount,
    previousCardBillAmount,
    previousCardInvestmentAmount,
    previousCardBillZeroConfirmed,
    livingExpenseLimitAmount,
  }) {
    const response = await this.connection.request('/rest/v1/accounting_periods', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        ledger_id: ledgerId,
        starts_on: startsOn,
        ends_on: endsOn,
        salary_amount: salaryAmount,
        previous_card_bill_amount: previousCardBillAmount,
        ...(previousCardInvestmentAmount !== undefined
          ? { previous_card_investment_amount: previousCardInvestmentAmount }
          : {}),
        previous_card_bill_zero_confirmed: previousCardBillZeroConfirmed,
        ...(livingExpenseLimitAmount !== undefined
          ? { living_expense_limit_amount: livingExpenseLimitAmount }
          : {}),
      }),
    });
    if (!response.ok) {
      if (previousCardInvestmentAmount !== undefined) {
        throw new Error('帳單投資金額尚未啟用，請先執行 supabase-0016-card-bill-investment.sql。');
      }
      if (livingExpenseLimitAmount !== undefined) {
        throw new Error('生活開銷上限尚未啟用，請先執行 supabase-0013-living-expense-limit.sql。');
      }
      throw new Error('無法儲存本期收入與信用卡帳單。');
    }
    const [period] = await response.json();
    return period;
  }

  async deleteAccountingPeriod({ ledgerId, startsOn }) {
    const parameters = new URLSearchParams({
      ledger_id: `eq.${ledgerId}`,
      starts_on: `eq.${startsOn}`,
    });
    const response = await this.connection.request(`/rest/v1/accounting_periods?${parameters}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) throw new Error('無法更新帳務週期，請稍後再試一次。');
  }

  async reassignFixedExpensePeriod({ ledgerId, fromStartsOn, toStartsOn, toEndsOn }) {
    const endExclusive = new Date(`${toEndsOn}T00:00:00Z`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const parameters = new URLSearchParams({
      ledger_id: `eq.${ledgerId}`,
      fixed_expense_rule_id: 'not.is.null',
      accounting_period_start: `eq.${fromStartsOn}`,
      occurred_at: `gte.${toStartsOn}T00:00:00+08:00`,
    });
    parameters.append('occurred_at', `lt.${endExclusive.toISOString().slice(0, 10)}T00:00:00+08:00`);
    const response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ accounting_period_start: toStartsOn }),
    });
    if (!response.ok) throw new Error('無法整理固定開銷週期，請稍後再試一次。');
  }

  async listOtherIncomeEntries({ ledgerId, startsOn, endsOn }) {
    const endExclusive = new Date(`${endsOn}T00:00:00Z`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const parameters = new URLSearchParams({
      select: 'id,name,amount,received_at,created_at',
      ledger_id: `eq.${ledgerId}`,
      order: 'received_at.desc',
    });
    parameters.append('received_at', `gte.${startsOn}T00:00:00+08:00`);
    parameters.append('received_at', `lt.${endExclusive.toISOString().slice(0, 10)}T00:00:00+08:00`);
    const response = await this.connection.request(`/rest/v1/other_income_entries?${parameters}`);
    if (!response.ok) throw new Error('無法讀取其他收入。');
    return response.json();
  }

  async createOtherIncomeEntry({ ledgerId, name, amount, receivedAt }) {
    const response = await this.connection.request('/rest/v1/other_income_entries', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        ledger_id: ledgerId,
        name,
        amount,
        received_at: receivedAt,
      }),
    });
    if (!response.ok) throw new Error('無法儲存其他收入。');
    const [income] = await response.json();
    return income;
  }

  async deleteOtherIncomeEntry({ ledgerId, incomeId }) {
    const parameters = new URLSearchParams({
      id: `eq.${incomeId}`,
      ledger_id: `eq.${ledgerId}`,
    });
    const response = await this.connection.request(`/rest/v1/other_income_entries?${parameters}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) throw new Error('無法刪除這筆其他收入，請確認網路後再試一次。');
  }

  async listFixedExpenseRules(ledgerId) {
    const parameters = new URLSearchParams({
      select: 'id,category_id,item_name,amount,payment_method,scheduled_day,recurrence_type,scheduled_month,sort_order,active_from,retired_at,created_at',
      ledger_id: `eq.${ledgerId}`,
      retired_at: 'is.null',
      order: 'sort_order.asc,created_at.asc',
    });
    const response = await this.connection.request(`/rest/v1/fixed_expense_rules?${parameters}`);
    if (response.ok) {
      this.fixedExpenseSchedulingSupported = true;
      return response.json();
    }

    const legacyParameters = new URLSearchParams({
      select: 'id,category_id,item_name,amount,payment_method,scheduled_day,active_from,retired_at,created_at',
      ledger_id: `eq.${ledgerId}`,
      retired_at: 'is.null',
      order: 'scheduled_day.asc,created_at.asc',
    });
    const legacyResponse = await this.connection.request(
      `/rest/v1/fixed_expense_rules?${legacyParameters}`,
    );
    if (!legacyResponse.ok) throw new Error('無法讀取固定開銷。');
    this.fixedExpenseSchedulingSupported = false;
    const legacyRules = await legacyResponse.json();
    return legacyRules.map((rule, index) => ({
      ...rule,
      recurrence_type: 'monthly',
      scheduled_month: null,
      sort_order: index,
    }));
  }

  async createFixedExpenseRule({
    ledgerId,
    categoryId,
    itemName,
    amount,
    paymentMethod,
    scheduledDay,
    recurrenceType,
    scheduledMonth,
    sortOrder,
  }) {
    const body = {
      ledger_id: ledgerId,
      category_id: categoryId,
      item_name: itemName,
      amount,
      payment_method: paymentMethod,
      scheduled_day: scheduledDay,
    };
    if (recurrenceType !== undefined || this.fixedExpenseSchedulingSupported === true) {
      Object.assign(body, {
        recurrence_type: recurrenceType ?? 'monthly',
        scheduled_month: recurrenceType === 'yearly' ? scheduledMonth : null,
        sort_order: sortOrder ?? 0,
      });
    }
    const response = await this.connection.request('/rest/v1/fixed_expense_rules', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('無法儲存固定開銷。');
    const [rule] = await response.json();
    return rule;
  }

  async updateFixedExpenseRule({
    ledgerId,
    ruleId,
    categoryId,
    itemName,
    amount,
    paymentMethod,
    scheduledDay,
    recurrenceType,
    scheduledMonth,
  }) {
    const parameters = new URLSearchParams({
      id: `eq.${ruleId}`,
      ledger_id: `eq.${ledgerId}`,
    });
    const body = {
      category_id: categoryId,
      item_name: itemName,
      amount,
      payment_method: paymentMethod,
      scheduled_day: scheduledDay,
    };
    if (recurrenceType !== undefined || this.fixedExpenseSchedulingSupported === true) {
      Object.assign(body, {
        recurrence_type: recurrenceType ?? 'monthly',
        scheduled_month: recurrenceType === 'yearly' ? scheduledMonth : null,
      });
    }
    const response = await this.connection.request(`/rest/v1/fixed_expense_rules?${parameters}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('無法更新固定開銷，請稍後再試一次。');
    const [rule] = await response.json();
    return rule;
  }

  async listFixedExpensePeriodOverrides({ ledgerId, accountingPeriodStart }) {
    const parameters = new URLSearchParams({
      select: 'fixed_expense_rule_id,accounting_period_start,amount',
      ledger_id: `eq.${ledgerId}`,
      accounting_period_start: `eq.${accountingPeriodStart}`,
    });
    const response = await this.connection.request(`/rest/v1/fixed_expense_period_overrides?${parameters}`);
    if (!response.ok) {
      this.fixedExpensePeriodOverridesSupported = false;
      return [];
    }
    this.fixedExpensePeriodOverridesSupported = true;
    return response.json();
  }

  async saveFixedExpensePeriodOverride({ ledgerId, ruleId, accountingPeriodStart, amount }) {
    const response = await this.connection.request(
      '/rest/v1/fixed_expense_period_overrides?on_conflict=fixed_expense_rule_id,accounting_period_start',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          ledger_id: ledgerId,
          fixed_expense_rule_id: ruleId,
          accounting_period_start: accountingPeriodStart,
          amount,
        }),
      },
    );
    if (!response.ok) throw new Error('固定開銷已更新，但本期金額儲存失敗。');
    return response.json();
  }

  async reorderFixedExpenseRules({ ledgerId, ruleIds }) {
    const response = await this.connection.request(
      '/rest/v1/rpc/reorder_fixed_expense_rules',
      {
        method: 'POST',
        body: JSON.stringify({
          p_ledger_id: ledgerId,
          p_rule_ids: ruleIds,
        }),
      },
    );
    if (!response.ok) throw new Error('無法儲存固定開銷順序，請稍後再試一次。');
  }

  async syncFixedExpenseEntry({
    ledgerId,
    ruleId,
    accountingPeriodStart,
    categoryId,
    itemName,
    amount,
    paymentMethod,
    occurredAt,
    shouldExist,
  }) {
    const parameters = new URLSearchParams({
      ledger_id: `eq.${ledgerId}`,
      fixed_expense_rule_id: `eq.${ruleId}`,
      accounting_period_start: `eq.${accountingPeriodStart}`,
    });
    const response = await this.connection.request(`/rest/v1/expense_entries?${parameters}`, {
      method: shouldExist ? 'PATCH' : 'DELETE',
      headers: { Prefer: shouldExist ? 'return=representation' : 'return=minimal' },
      body: shouldExist ? JSON.stringify({
        category_id: categoryId,
        item_name: itemName,
        amount,
        payment_method: paymentMethod,
        occurred_at: occurredAt,
      }) : undefined,
    });
    if (!response.ok) throw new Error('固定開銷已更新，但本期紀錄同步失敗，請重新整理後再試。');
    return shouldExist ? response.json() : null;
  }

  async deleteFixedExpenseRule({ ledgerId, ruleId, retiredAt }) {
    const parameters = new URLSearchParams({
      id: `eq.${ruleId}`,
      ledger_id: `eq.${ledgerId}`,
    });
    const response = await this.connection.request(`/rest/v1/fixed_expense_rules?${parameters}`, {
      method: 'PATCH',
      body: JSON.stringify({ retired_at: retiredAt }),
    });
    if (!response.ok) throw new Error('無法刪除固定開銷，請稍後再試一次。');
  }
}

export function startGoogleSignIn({ supabaseUrl, redirectTo }) {
  const url = new URL(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/authorize`);
  url.searchParams.set('provider', 'google');
  url.searchParams.set('redirect_to', redirectTo);
  window.location.assign(url.toString());
}

export async function sendMagicLink({
  supabaseUrl,
  supabaseAnonKey,
  email,
  redirectTo,
  fetchImpl = fetch,
}) {
  const response = await fetchImpl.call(globalThis, `${supabaseUrl.replace(/\/$/, '')}/auth/v1/otp`, {
    method: 'POST',
    headers: {
      apikey: supabaseAnonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email,
      create_user: true,
      options: { emailRedirectTo: redirectTo },
    }),
  });

  if (!response.ok) {
    throw new Error('無法寄送登入連結。請確認 Supabase 的 Email 登入已啟用後再試一次。');
  }
}
