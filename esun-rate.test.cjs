const assert = require('node:assert/strict');
const test = require('node:test');
const handler = require('./api/esun-rate.js');

const bankHtml = `<script type="application/ld+json" nonce="quote">
{"mainEntity":{"itemListElement":[
{"name":"日圓 即期匯率 銀行買入","currency":"JPY","currentExchangeRate":{"price":"0.2047","validFrom":"2026-11-30T02:35:20+08:00"}},
{"name":"日圓 即期匯率 銀行賣出","currency":"JPY","currentExchangeRate":{"price":"0.2087","validFrom":"2026-11-30T02:35:20+08:00"}},
{"name":"日圓 現金匯率 銀行賣出","currency":"JPY","currentExchangeRate":{"price":"0.2107","validFrom":"2026-11-30T02:35:20+08:00"}}
]}}</script>`;

test('玉山報價只取日圓即期賣出，不會誤用買入或現鈔', () => {
  assert.deepEqual(handler.extractSpotSellRate(bankHtml, 'JPY'), {
    currency: 'JPY', rate: 0.2087,
    quotedAt: '2026-11-30T02:35:20+08:00', kind: 'spot_sell',
  });
  assert.equal(handler.extractSpotSellRate(bankHtml, 'USD'), null);
});

test('報價 API 回傳玉山匯率並拒絕不支援的幣別', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, text: async () => bankHtml });
  const response = () => ({
    headers: {}, statusCode: null, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });
  try {
    const ok = response();
    await handler({ method: 'GET', query: { currency: 'JPY' } }, ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.rate, 0.2087);
    assert.equal(ok.headers['Cache-Control'].includes('s-maxage=600'), true);
    const unsupported = response();
    await handler({ method: 'GET', query: { currency: 'KRW' } }, unsupported);
    assert.equal(unsupported.statusCode, 400);
  } finally {
    global.fetch = originalFetch;
  }
});
