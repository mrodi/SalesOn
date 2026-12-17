import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSources, compareOffers } from './deals.mjs';

const request = { model: 'Vivo X300 Pro', variant: 'CN 12/512', city: 'Казань', targetRub: 70000 };
const base = {
  ...request, source: 'Ozon', url: 'https://www.ozon.ru/product/970001019/',
  inStock: true, priceVerified: true, priceRub: 64000, shippingRub: 0, feesRub: 0,
  dispatch: 'international', customsRub: 7500,
};

test('ranks the selected variant by all mandatory costs and checks the target against the total', () => {
  const result = compareOffers([
    base,
    { ...base, priceRub: 69000, dispatch: 'domestic', customsRub: undefined, shippingRub: 199.99 },
    { ...base, variant: 'CN 16/512' },
    { ...base, variant: 'Global 12/512' },
  ], request);
  assert.deepEqual(result.comparable.map(row => [row.totalRub, row.meetsTarget]), [[69199.99, true], [71500, false]]);
});

test('keeps marketplace estimates and incomplete costs outside the verified ranking', () => {
  const { comparable, candidates } = compareOffers([
    { ...base, shippingRub: undefined, customsRub: undefined, paymentCondition: 'Карта банка', city: 'Москва' },
    { ...base, customsEstimated: true },
    { ...base, priceVerified: false },
  ], request);
  assert.deepEqual(comparable, []);
  assert.deepEqual(candidates[0].missing, ['доставка', 'таможня', 'условия для выбранного города', 'доступность способа оплаты']);
  assert.equal(candidates[0].knownSubtotalRub, 64000);
  assert.equal(candidates[0].totalRub, null);
  assert.equal(candidates[1].totalRub, 71500);
  assert.ok(candidates.slice(1).every(row => row.estimated));
});

test('estimates personal-parcel duty from the greater excess and prefers a marketplace amount', () => {
  const personalParcel = { declaredRub: 64000, euroRub: 100, weightKg: 0.8 };
  const { comparable, candidates } = compareOffers([
    { ...base, customsRub: undefined, personalParcel },
    { ...base, personalParcel },
    { ...base, customsRub: undefined, personalParcel: { ...personalParcel, declaredRub: 10000, weightKg: 32 } },
  ], request);
  assert.equal(comparable[0].customsRub, 7500);
  assert.deepEqual(candidates.map(row => row.customsRub), [6600, 200]);
});

test('distinguishes candidate discovery, CAPTCHA, redirect loops and redirects to another origin', async () => {
  const results = await checkSources('Vivo X300 Pro', 'Казань', async url => {
    if (url.hostname === 'market.yandex.ru') {
      assert.equal(url.searchParams.has('lr'), false);
      return new Response('<a href="/card/vivo-x300-pro/123?utm=src">Vivo</a><a href="/card/vivo-x300-pro/123">Vivo</a>');
    }
    if (url.hostname === 'www.wildberries.ru') return Response.redirect('https://www.wildberries.ru/showcaptcha');
    if (url.hostname === 'www.ozon.ru') return Response.redirect(url, 307);
    return Response.redirect('https://example.com/session');
  });
  assert.deepEqual(results.map(row => row.status), ['candidate_links', 'captcha', 'redirect_limit', 'redirect_to_another_origin']);
  assert.deepEqual(results[0].candidates, ['https://market.yandex.ru/card/vivo-x300-pro/123']);
});
