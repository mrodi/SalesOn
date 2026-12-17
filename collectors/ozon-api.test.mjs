import test from 'node:test';
import assert from 'node:assert/strict';
import { OzonMpstatsClient, normalizeMpstatsCard, ozonLink } from './ozon-api.mjs';

const id = '970001020';
// Synthetic API payload: transport and mapping test, not a supplier observation.
const card = () => ({ id: Number(id), name: 'ASUS ROG Strix Scope II RX',
  link: `https://ozon.ru/context/detail/id/${id}`, seller: { id: 970001021, name: 'Leotech' },
  price: { price: 23000, final_price: 12476, ozon_card_price: 11229 }, updated: '2026-10-08 12:00:00' });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

test('missing credentials fail before network requests', async () => {
  let called = false;
  const client = new OzonMpstatsClient({ fetchImpl: async () => { called = true; } });
  await assert.rejects(client.search('ASUS ROG Strix Scope II RX'), error => error.status === 'credentials_required');
  assert.equal(called, false);
});
test('keyword discovery followed by details returns only bounded, unique candidates and private authorization headers', async () => {
  const requests = [];
  const token = 'synthetic-test-token';
  const client = new OzonMpstatsClient({ token, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return new URL(url).pathname.endsWith('/items') ? json({ total: 100, data: [{ id }, { id }, { id: '970001022' }] }) : json(card());
  } });
  const report = await client.search('ASUS ROG Strix Scope II RX', { limit: 2 });
  assert.equal(requests.length, 2);
  const discovery = new URL(requests[0].url);
  assert.equal(discovery.searchParams.get('keyword'), 'ASUS ROG Strix Scope II RX');
  assert.equal(discovery.searchParams.has('auth-token'), false);
  assert.equal(requests[0].options.headers['X-Mpstats-TOKEN'], token);
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(JSON.parse(requests[0].options.body).endRow, 2);
  assert.equal(report.offers[0].url, `https://ozon.ru/context/detail/id/${id}`);
  assert.equal(report.offers[0].priceAvailable, true);
  assert.equal(report.offers[0].rawPrices[1].rawAmount, 12476);
  assert.equal(report.offers[0].rawPrices[1].amountMinor, null);
  assert.equal(JSON.stringify(report).includes(token), false);
  assert.equal(report.discovery.fullMarketplaceCoverageVerified, false);
});
test('does not infer price units, city, freshness, bank eligibility or exact variant from an API row', () => {
  const result = normalizeMpstatsCard(card(), { expectedId: id, city: 'Казань' });
  assert.equal(result.city, null);
  assert.equal(result.cityVerified, false);
  assert.equal(result.sourceUpdatedAtRaw, '2026-10-08 12:00:00');
  assert.equal(result.sourceUpdatedAtTimezone, null);
  assert.equal(result.freshnessVerified, false);
  assert.equal(result.rawPrices[2].bankEligibilityVerified, false);
  assert.equal(result.variantVerified, false);
  assert.equal(result.eligibleForRanking, false);
  assert.equal(result.rawPrices[0].sourceField, 'price.price');
  assert.equal(result.rawPrices[1].sourceField, 'price.final_price');
});
test('explicit price-unit choice maps decimal rubles and integer kopecks without changing price categories', () => {
  const input = card(); input.price.final_price = '12476.35';
  const rubles = normalizeMpstatsCard(input, { expectedId: id, priceUnit: 'rubles' });
  assert.equal(rubles.rawPrices[1].amountMinor, 1247635);
  const kopecks = normalizeMpstatsCard(card(), { expectedId: id, priceUnit: 'kopecks' });
  assert.equal(kopecks.rawPrices[1].amountMinor, 12476);
  assert.equal(kopecks.eligibleForRanking, false);
});
test('rejects foreign, credential-bearing and wrong-SKU links and never fabricates a product URL', () => {
  for (const link of [`https://example.com/product/${id}/`, `https://user:secret@www.ozon.ru/product/${id}/`,
    'https://www.ozon.ru/product/different-970001022/', undefined]) {
    const result = normalizeMpstatsCard({ ...card(), link }, { expectedId: id });
    assert.equal(result.status, 'invalid_product_link');
    assert.equal(result.url, null);
  }
  assert.equal(ozonLink(`https://www.ozon.ru/product/asus-${id}/?sh=x`, id), `https://www.ozon.ru/product/asus-${id}/`);
  assert.throws(() => normalizeMpstatsCard({ ...card(), id: 970001022 }, { expectedId: id }), error => error.status === 'source_product_identity_mismatch');
});
test('missing current price is not replaced with a list price or a card price', async () => {
  const input = card(); delete input.price.final_price;
  const client = new OzonMpstatsClient({ token: 'test', fetchImpl: async () => json(input) });
  const result = await client.readCards([id]);
  assert.equal(result.offers.length, 0);
  assert.equal(result.errors[0].status, 'missing_final_price');
});
test('identical concurrent searches share a fetch, then use cache without changing observation timestamps', async () => {
  let requests = 0, now = Date.parse('2026-10-08T10:00:00Z');
  let finishDiscovery;
  const pending = new Promise(resolve => { finishDiscovery = resolve; });
  const client = new OzonMpstatsClient({ token: 'test', now: () => now, cacheTtlMs: 60000,
    fetchImpl: async url => { requests++;
      if (new URL(url).pathname.endsWith('/items')) { await pending; return json({ total: 1, data: [{ id }] }); }
      return json(card());
    } });
  const first = client.search('ASUS ROG Strix Scope II RX');
  const second = client.search('  asus   rog strix scope ii rx ');
  finishDiscovery();
  const results = await Promise.all([first, second]);
  assert.equal(requests, 2);
  assert.equal(results[1].joinedExistingRequest, true);
  now += 30000;
  const cached = await client.search('ASUS ROG Strix Scope II RX');
  assert.equal(cached.servedFromCache, true);
  assert.equal(cached.receivedAt, results[0].receivedAt);
  assert.equal(requests, 2);
  now += 60000;
  await client.search('ASUS ROG Strix Scope II RX');
  assert.equal(requests, 4);
});
test('city-scoped queries do not reuse a differently scoped cache entry', async () => {
  let requests = 0;
  const client = new OzonMpstatsClient({ token: 'test', fetchImpl: async () => { requests++; return json(card()); } });
  await client.readCards([id], { city: 'Казань' });
  await client.readCards([id], { city: 'Москва' });
  assert.equal(requests, 2);
});
test('rate limits and pending/auth responses stop detail requests instead of creating retries or empty prices', async () => {
  for (const status of [202, 401, 403, 429, 503]) {
    let calls = 0;
    const client = new OzonMpstatsClient({ token: 'test', fetchImpl: async () => { calls++; return json({}, status, { 'retry-after': '60' }); } });
    const result = await client.readCards([id, '970001022']);
    assert.equal(result.pausedForAttention, true);
    assert.equal(result.offers.length, 0);
    assert.equal(result.errors[0].httpStatus, status);
    assert.equal(calls, 1);
    if (status === 429) assert.equal(result.errors[0].retryAfterSeconds, 60);
  }
});
test('provider error messages cannot leak credentials to results', async () => {
  const token = 'private-sentinel';
  const client = new OzonMpstatsClient({ token, fetchImpl: async () => { throw new Error(`failed token=${token}`); } });
  const result = await client.readCards([id]);
  assert.equal(result.errors[0].status, 'transport_error');
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.equal(result.pausedForAttention, true);
});
test('malformed search results and invalid input are distinguished from an empty search', async () => {
  for (const data of [{}, { data: [{ id: 'wrong' }] }]) {
    const client = new OzonMpstatsClient({ token: 'test', fetchImpl: async () => json(data) });
    await assert.rejects(client.search('ASUS'), error => error.status === 'invalid_search_response');
  }
  const client = new OzonMpstatsClient({ token: 'test', fetchImpl: async () => json({ data: [], total: 0 }) });
  assert.equal((await client.search('ASUS')).status, 'no_candidates_received');
  await assert.rejects(client.search(''), error => error.status === 'invalid_search_request');
  await assert.rejects(client.search('ASUS', { limit: 100 }), error => error.status === 'invalid_search_request');
  await assert.rejects(client.readCards(['970001020/../../']), error => error.status === 'invalid_product_ids');
});
