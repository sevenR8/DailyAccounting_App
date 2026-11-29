const SOURCE_URL = 'https://www.esunbank.com/zh-tw/personal/deposit/rate/forex/foreign-exchange-rates';
const BANK_CURRENCIES = new Set(['JPY', 'USD', 'EUR', 'GBP', 'HKD', 'SGD']);

function extractSpotSellRate(html, currency) {
  const scripts = String(html).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, contents] of scripts) {
    let structured;
    try { structured = JSON.parse(contents); } catch (_error) { continue; }
    const entries = structured?.mainEntity?.itemListElement;
    if (!Array.isArray(entries)) continue;
    const quote = entries.find((entry) =>
      entry.currency === currency && String(entry.name).endsWith('即期匯率 銀行賣出'));
    const rate = Number(quote?.currentExchangeRate?.price);
    const quotedAt = quote?.currentExchangeRate?.validFrom;
    if (Number.isFinite(rate) && rate > 0 && Number.isFinite(Date.parse(quotedAt))) {
      return { currency, rate, quotedAt, kind: 'spot_sell' };
    }
  }
  return null;
}

async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'method_not_allowed' });
  }
  const currency = String(request.query?.currency || '').toUpperCase();
  if (!BANK_CURRENCIES.has(currency)) {
    return response.status(400).json({ error: 'unsupported_currency' });
  }
  try {
    const result = await fetch(SOURCE_URL + '?currency=' + currency, {
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) throw new Error('bank_unavailable');
    const quote = extractSpotSellRate(await result.text(), currency);
    if (!quote) throw new Error('bank_quote_missing');
    response.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=300');
    return response.status(200).json(quote);
  } catch (_error) {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(503).json({ error: 'bank_quote_unavailable' });
  }
}

module.exports = handler;
module.exports.extractSpotSellRate = extractSpotSellRate;
