import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inspectPage } from '../extensions/price-check/browser.mjs';
import { goodsLookup } from '../extensions/price-check/goods.mjs';
import { extractGoodsOffer } from '../extensions/price-check/market.mjs';
import { collectGoods } from '../extensions/price-check/monitor.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SALESON_PLAYWRIGHT_PATH || 'playwright');

test('opens the offer list and reads storefront links and linked products in the same panel', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent(`<base href="https://www.ozon.ru/">
      <div data-widget="webBestSeller"><button>Ещё 2</button><span>Есть дешевле от 44 755 ₽</span></div>
      <div id="seller-list" hidden>
        <div><a href="/seller/970001024/">Фото</a><a href="/seller/970001024/">Электроника 3C</a>
          <a href="/modal/customs-duty?product_id=970001025"><strong>7 500 ₽</strong> таможенный платёж</a>
          <strong>44 755 ₽</strong><button>В корзину</button></div>
        <div><a href="/product/970001025/">OnePlus 16</a><strong>82 600 ₽</strong></div>
      </div>
      <div><a href="/seller/970001026/">Реклама</a><strong>100 ₽</strong></div>`);
    await page.evaluate(() => {
      document.querySelector('[data-widget="webBestSeller"] button').onclick = event => {
        event.preventDefault();
        const panel = document.querySelector('#seller-list');
        panel.hidden = !panel.hidden;
      };
    });
    const read = mode => page.evaluate(({ mode, source }) => {
      const readPage = new Function(`return (${source})`)();
      return readPage(mode, 'ozon', 'OnePlus');
    }, { mode, source: String(inspectPage) });
    assert.equal((await read('card')).ozonSellerFloor, 44755);
    assert.deepEqual((await read('ozon-sellers')).sellers, []);
    assert.equal(await read('open-ozon-sellers'), true);
    assert.equal(await read('open-ozon-sellers'), true);
    const sellers = [
      { sellerUrl: 'https://www.ozon.ru/seller/970001024/', offerUrl: undefined, price: 44755, sellerName: 'Электроника 3C',
        duty: '7 500 ₽ таможенный платёж' },
      { sellerUrl: undefined, offerUrl: 'https://www.ozon.ru/product/970001025/', price: 82600 },
    ];
    const readSellers = async () => (await read('ozon-sellers')).sellers.map(({ customsText, ...offer }) => offer);
    assert.deepEqual(await readSellers(), sellers);
    await page.evaluate(() => {
      const panel = document.querySelector('#seller-list');
      panel.removeAttribute('id');
      panel.setAttribute('role', 'dialog');
      panel.insertAdjacentHTML('afterbegin', '<h2>Другие предложения от продавцов на Ozon</h2>');
    });
    assert.deepEqual(await readSellers(), sellers);
  } finally { await browser.close(); }
});

test('reads the selected Ozon watch price in its purchase block after reviews and accepts its exact link', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const card = 'https://www.ozon.ru/product/huawei-smart-chasy-watch-fit-9-chernyy-tsvet-970001027/';
    const direct = `${card}?from_sku=970001028&oos_search=false`;
    const tab = { id: 1, status: 'complete', url: direct };
    await page.route(direct, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <h1>HUAWEI Смарт-часы WATCH FIT 9, чёрный цвет</h1>
      <h2>Отзывы о товаре</h2><p>Нет в наличии</p>
      <div data-widget="webSale">
        <div data-widget="webPrice"><div>6 288 ₽</div><div>С банками</div><div>6 525 ₽</div>
          <div>31 882 ₽</div><div>С другими банками</div></div>
        <div data-widget="webAddToCart"><button>В корзине</button></div>
      </div>
      <div data-widget="webBestSeller"><button>Есть быстрее<br>от 7 081 ₽</button></div>` }));
    const read = args => page.evaluate(({ source, args }) => new Function(`return (${source})`)()(...args), { source: String(inspectPage), args });
    const visited = [];
    globalThis.chrome = {
      tabs: {
        create: async ({ url, active }) => { assert.equal(active, false); visited.push(url); await page.goto(url); return tab; },
        get: async () => tab, remove: async () => {},
      },
      scripting: { executeScript: async ({ args }) => [{ result: await read(args) }] },
    };
    const result = await collectGoods({ query: direct, city: 'Казань' });
    assert.deepEqual(visited, [direct]);
    assert.deepEqual(result.rows.map(row => [row.url, row.best.price, row.price]), [[card, 6288, 6525]]);
    const capture = await read(['card', 'ozon', '.', true]);
    assert.equal(extractGoodsOffer(capture, 'Казань', goodsLookup('Huawei WATCH FIT 9')).best.price, 6288);
    await page.locator('[data-widget="webSale"] button').evaluate(button => { button.hidden = true; });
    const sold = await read(['card', 'ozon', '.', true]);
    assert.equal(extractGoodsOffer(sold, 'Казань', goodsLookup('Huawei WATCH FIT 9')), null);
  } finally { delete globalThis.chrome; await browser.close(); }
});

test('reads the visible customs link for the selected Ozon SKU outside the captured text', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const card = 'https://www.ozon.ru/product/vivo-x300-pro-970001029/';
    await page.route(card, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <h1>vivo X300 Pro Ростест 16/512 ГБ</h1><p>72 173 ₽</p><button>В корзину</button>
      <div data-widget="webAspects">
        <div><div>Объем оперативной памяти, ГБ: 16</div>
          <div><a data-spec-prerender="true" href="/product/vivo-x300-pro-970001030/?from_sku=970001029">12 ГБ</a><span>16 ГБ</span></div></div>
        <div><div>Встроенная память: 512 ГБ</div><div><a href="/product/vivo-x300-pro-970001031/">256 ГБ</a></div></div>
        <a aria-disabled="true" href="/product/vivo-x300-pro-9999/">8/512 ГБ</a>
      </div>
      <a href="/modal/customs-duty?product_id=970001032">3 000 ₽ доплата за таможенный платёж</a>
      ${'<div>Строка страницы</div>'.repeat(220)}
      <a hidden href="/modal/customs-duty?product_id=970001029">1 ₽ доплата за таможенный платёж</a>
      <a href="/modal/customs-duty?product_id=970001029"><span>~9 292 ₽</span><br>доплата за таможенный платёж</a>` }));
    await page.goto(card);
    const capture = await page.evaluate(source => new Function(`return (${source})`)()('card', 'ozon', 'X300 Pro'), String(inspectPage));
    assert.equal(capture.lines.some(line => line.includes('9 292')), false);
    assert.match(capture.ozonDetails.duty, /^~9 292 ₽\s+доплата за таможенный платёж$/u);
    assert.deepEqual(capture.ozonVariants, [
      { url: 'https://www.ozon.ru/product/vivo-x300-pro-970001030/?from_sku=970001029', label: '12 ГБ', ramOption: true },
      { url: 'https://www.ozon.ru/product/vivo-x300-pro-970001031/', label: '256 ГБ', ramOption: false },
    ]);
  } finally { await browser.close(); }
});

test('reads the separate Wildberries brand and the next page of the same search', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const search = 'https://www.wildberries.ru/catalog/0/search.aspx?search=Huawei+Watch+Fit+4&sort=priceup';
    await page.route(search, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <article data-nm-id="123">
        <a href="/catalog/123/detail.aspx"></a>
        <span class="product-card__brand">Huawei</span><span class="product-card__name">Смарт-часы WATCH FIT 9</span>
        <strong>7 691 ₽</strong> с WB Кошельком
      </article>
      <a href="?search=Другое&sort=priceup&page=2">Другая выдача</a>
      <a href="?search=Huawei+Watch+Fit+4&page=2">Без сортировки</a>
      <a href="?search=Huawei+Watch+Fit+4&sort=priceup&page=2">Дальше</a>` }));
    await page.goto(search);
    const capture = await page.evaluate(source => new Function(`return (${source})`)()('search', 'wb', '.', true), String(inspectPage));
    assert.deepEqual(capture.entries, [{ title: 'Huawei Смарт-часы WATCH FIT 9', price: 7691,
      url: 'https://www.wildberries.ru/catalog/123/detail.aspx', condition: 'WB Кошелёк' }]);
    assert.equal(capture.next, `${search}&page=2`);
  } finally { await browser.close(); }
});

test('automatic search parses split Ozon listings and a linked colour using the rendered DOM', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const prefix = 'https://www.ozon.ru/product/huawei-smart-chasy-watch-fit-9-';
    const violet = prefix + 'svetlo-fioletovyy-761/';
    const black = prefix + 'chernyy-762/';
    const linked = black + '?from_sku=761&oos_search=false';
    const fixture = url => {
      if (url.includes('/search/')) return `
        <section><a href="${violet}">Распродажа</a><p>8 004 ₽</p>
        <a href="${violet}?promo=true">Смарт-часы WATCH FIT 9, Светло-фиолетовый</a></section>
        <section><a href="${prefix}pro-763/">Смарт-часы WATCH FIT 9 Pro</a></section>
        <section><a href="${prefix}764/">Защитное стекло для Huawei Watch Fit 9</a></section>`;
      const first = url === violet;
      return `<h1>HUAWEI Смарт-часы WATCH FIT 9, ${first ? 'фиолетовый' : 'чёрный'}</h1>
        <div data-widget="webAspects"><a href="${prefix}pro-765/">Pro</a></div>
        <div data-widget="webAspects"><a href="${first ? linked : violet.replace('&','&amp;')}">Цвет</a></div>
        <div data-widget="webBestSeller"><button>Есть быстрее от 9 299 ₽</button></div>
        <div data-widget="webSale"><div data-widget="webPrice">
        <p>${first ? '8 004' : '6 299'} ₽</p><p>С банками</p>
        <p>${first ? '8 308' : '6 538'} ₽</p><p>31 974 ₽</p><p>С другими банками</p></div>
        <div data-widget="webAddToCart"><button>В корзину</button></div></div>Без пошлины`;
    };
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture(route.request().url()) }));
    const visits = [];
    const navigate = async ({ url }) => {
      visits.push(url);
      await page.goto(url);
      return { id: 1 };
    };
    globalThis.chrome = {
      storage: { local: { get: async k => k === 'saleson-disabled-shops' ? { [k]: ['wb', 'market', 'ali'] } : {} } },
      tabs: { create: navigate, update: (_, opts) => navigate(opts), get: () => ({ status: 'complete', url: page.url() }), remove: async () => {} },
      scripting: { executeScript: async ({ func, args }) => [{ result: await page.evaluate(({ source, args }) =>
        new Function('return (' + source + ')')()(...args), { source: String(func), args }) }] },
    };
    const result = await collectGoods({ query: 'Huawei WATCH FIT 9', city: 'Казань' });
    assert.equal(result.coverage[0].blocked, 0);
    assert.deepEqual(visits.slice(2), [violet, linked]);
    assert.deepEqual(result.rows.map(row => [row.url, row.best.price, row.price]), [[black,6299,6538],[violet,8004,8308]]);
  } finally { delete globalThis.chrome; await browser.close(); }
});
