import test from 'node:test';
import assert from 'node:assert/strict';
import { collectGoods } from '../extensions/price-check/monitor.mjs';
import { inspectPage } from '../extensions/price-check/browser.mjs';

const title = 'Huawei WATCH FIT 9';
const product = id => 'https://www.ozon.ru/product/huawei-watch-fit-9-' + id + '/';
const card = (price, ...variants) => ({ title, lines: [title, price + ' ₽', 'Без пошлины', 'В корзину'],
  ozonVariants: variants.map(url => ({ url })) });

async function search(t, entries, read) {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { now += ms; queueMicrotask(fn); });
  const tab = { id: 1, status: 'complete' };
  const visits = [];
  const navigate = ({ url }) => {
    tab.url = url;
    if (url.includes('/product/')) visits.push(url);
    return tab;
  };
  globalThis.chrome = {
    storage: { local: { get: async k => k === 'saleson-disabled-shops' ? { [k]: ['wb', 'market', 'ali'] } : {} } },
    tabs: { create: navigate, update: (_, opts) => navigate(opts), get: () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      const url = tab.url;
      const result = mode === 'search' ? { entries: typeof entries === 'function' ? entries(url) : entries }
        : read(url, visits, mode);
      return [{ result: { url, ...result } }];
    } },
  };
  t.after(() => { delete globalThis.chrome; });
  const { rows, coverage: [scan] } = await collectGoods({ query: title, city: 'Казань' });
  assert.ifError(scan.error);
  return { rows, scan, visits };
}

test('follows a second colour hop and stops on a cycle, without substituting a seller price', async t => {
  const first = product(11), next = product(12), last = product(13) + '?from_sku=12';
  const pages = new Map([[first, card(7081, next)], [next, card(7900, last)], [last, {
    ...card(7081, first), ozonDetails: { inStock: true, priceText: '6 376 ₽\nС банками Ozon\n6 724 ₽\nС другими банками' },
  }]]);
  const { visits, rows, scan } = await search(t, [{ title, url: first }], url => pages.get(url));
  assert.deepEqual(visits, [first, next, last]);
  assert.deepEqual([rows[0].best.price, rows[0].price, rows[0].best.condition], [6376, 6724, 'С банками Ozon']);
  assert.ok(scan.trace.some(e => e.sku === '13' && e.parent === '12'));
  assert.ok(scan.trace.some(e => e.sku === '13' && e.stage === 'В таблице'));
});

test('retry a failed search SKU through its variant URL, record the original failure', async t => {
  const a = product(21), b = product(22), linked = a + '?from_sku=22';
  const { visits, rows, scan } = await search(t, [a,b].map(url => ({ title, url })), url =>
    url === a ? { title, lines: [title, 'В корзину', 'Без пошлины'] } : url === b ? card(7300, linked) : card(6500, b));
  assert.deepEqual(visits, [a, b, linked]);
  assert.equal(rows[0].best.price, 6500);
  assert.equal(scan.blocked, 0);
  assert.ok(scan.trace.some(e => e.sku === '21' && e.reason === 'Цена не прочитана'));
});

test('distinguish blocked pages, DOM errors, mismatched SKU, timeout and parser rejection', async t => {
  const entries = [31,32,33,34,35].map(id => ({ title, url: product(id) }));
  const { scan, rows } = await search(t, entries, url => {
    if (url === product(31)) return { blocked: true };
    if (url === product(32)) throw new Error('injection failed');
    if (url === product(33)) return { ...card(1000), url: product(99) };
    if (url === product(34)) return { title: '' };
    return { ...card(6000), title: title + ' Pro' };
  });
  assert.equal(rows.length, 0);
  assert.deepEqual(scan.trace.filter(e => e.requested).map(e => e.reason), [
    'Доступ ограничен', 'Ошибка чтения DOM', 'Не совпадает артикул', 'Тайм-аут ожидания заголовка', 'Не совпадает модель или характеристика',
  ]);
  assert.equal(scan.trace.find(e => e.requested === '33').sku, '99');
});

test('Ozon connection incident is not an empty search', t => {
  globalThis.location = new URL('https://www.ozon.ru/search/?text=test');
  globalThis.document = { title: 'Похоже, нет соединения', body: { innerText: 'Похоже, нет соединения\nВыключите VPN\nИнцидент: xxx' },
    querySelector: () => null, querySelectorAll: () => [] };
  t.after(() => { delete globalThis.location; delete globalThis.document; });
  assert.equal(inspectPage('search', 'ozon', '.', true).blocked, true);
});

test('Ozon split anchors with brand only in slug lead to a cheaper linked SKU', async t => {
  const white = 'https://www.ozon.ru/product/huawei-smart-chasy-watch-fit-9-belyy-white-970001033/';
  const black = 'https://www.ozon.ru/product/huawei-smart-chasy-watch-fit-9-chernyy-tsvet-970001027/';
  const entries = [
    { title: 'Распродажа', url: white, price: 6818 },
    { title: 'Смарт-часы WATCH FIT 9 , белый white', url: white + '?at=other' },
    { title: 'Смарт-часы WATCH FIT 9 Pro', url: product(50), price: 6900 },
    { title: 'Защитное стекло для Huawei Watch Fit 9', url: product(51), price: 650 },
    { title: 'Ремешок для Huawei Watch Fit 9', url: product(52), price: 710 },
  ];
  const { visits, rows, scan } = await search(t, entries, url => url === white ? {
    ...card(6818, black + '?from_sku=970001033'), title: 'Смарт-часы WATCH FIT 9', brand: 'HUAWEI',
  } : { ...card(7095), ozonDetails: { hasSale: true, inStock: true, priceText: '6 299 ₽\nС банками\n6 538 ₽\n31 974 ₽\nС другими банками' } });
  assert.deepEqual(visits, [white, black + '?from_sku=970001033']);
  assert.deepEqual(rows.map(row => [row.best.price, row.price]), [[6299, 6538], [6818, 6818]]);
  assert.ok(scan.trace.some(e => e.sku === '970001033' && e.viaUrl && e.rank === 1));
});

test('rejects conflicting card even when the slug matched, missing primary price and absent cart', async t => {
  const entries = [41, 42, 43, 44].map(id => ({ title, url: product(id) }));
  const { rows } = await search(t, entries, url => {
    if (url === product(41)) return { ...card(5100), title: 'Garmin Watch Fit 9' };
    if (url === product(42)) return { ...card(5300), ozonDetails: { hasSale: true, inStock: true } };
    if (url === product(43)) return { ...card(5600), ozonDetails: { hasSale: true, priceText: '5 340 ₽' } };
    return { title, lines: [title, 'Есть быстрее', 'от 6 000 ₽', 'В корзину'] };
  });
  assert.equal(rows.length, 0);
});

test('accepts AliExpress local item URLs and keeps the selected SKU without tracking', async () => {
  const { cardLink, extractGoodsOffer } = await import('../extensions/price-check/market.mjs');
  const { goodsLookup } = await import('../extensions/price-check/goods.mjs');
  const url = 'https://aliexpress.ru/item/1_970001034.html?shpMethod=AE_RU_WB_PUDO&sku_id=970001035';
  const fit = goodsLookup(title);
  assert.equal(cardLink(url).url, 'https://aliexpress.ru/item/1_970001034.html?sku_id=970001035');
  assert.equal(cardLink(url.replace('1_', 'fake_')), null);
  const offer = extractGoodsOffer({ url, title, lines: [title, '8 499 ₽', '10 624 ₽', 'в Казань бесплатно', 'В корзину'] }, 'Казань', fit);
  assert.equal(offer.best.price, 8499);
  for (const name of ['129 ₽ 4.9 Ремешок спортивный для Huawei Watch Fit 9', 'Пленка DUNTIS для Huawei Watch Fit 9', 'Huawei Watch Fit 9/4 Pro']) {
    assert.equal(fit.accepts(name), false);
  }
  assert.equal(fit.accepts('Умные часы Huawei Watch Fit 9, ремешок из силикона'), true);
});

test('per-SKU retry stays bounded and a permanently failed card is reported only once', async t => {
  const a = product(91), b = product(92);
  const { visits, scan } = await search(t, [{ title, url: a }], url =>
    url === a ? card(7020, b) : { title, lines: [title, 'Без пошлины', 'В корзину'] });
  assert.deepEqual(visits, [a,b,b]);
  assert.equal(scan.issues.length, 1);
  assert.match(scan.issues[0].stage, /Цена не прочитана/);
});
