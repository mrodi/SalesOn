import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { defaultProduct } from '../extensions/price-check/catalog.mjs';
import { inspectResalePage, resaleOffer, resaleSearchUrl } from '../extensions/price-check/resale.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SALESON_PLAYWRIGHT_PATH || 'playwright');
const search = new URL(resaleSearchUrl(defaultProduct));
const listing = new URL('/kazan/telefony/vivo_x300_pro_12512_gb_970001017', search);
const title = 'vivo X300 Pro, 12/512 ГБ, 2 SIM';
const secondPage = new URL(search);
secondPage.searchParams.set('p', '2');

test('reads public Avito markup and verifies price and condition in the full listing', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' }));
    const read = async (url, html, mode, pageNumber = '1', path = url.pathname) => {
      await page.goto(url.href);
      await page.setContent(`<meta charset="utf-8"><main>${html}</main>`);
      return page.evaluate(({ source, mode, path, pageNumber }) => {
        const reader = new Function(`return (${source})`)();
        return reader(mode, path, pageNumber);
      }, { source: String(inspectResalePage), mode, path, pageNumber });
    };

    await t.test('reads the catalog, visible rouble price, state and same-search next page', async () => {
      const body = `<h1>Мобильные телефоны</h1><div data-marker="catalog-serp"><div data-marker="item">
        <a data-marker="item-title" href="${listing.href}?context=example">${title}</a>
        <p data-marker="item-price"><span data-marker="item-price-value">59&nbsp;990&nbsp;₽</span></p>
        <p data-marker="item-specific-params">Новый, 6.78″</p><div data-marker="item-location">Казань</div>
        <meta itemprop="description" content="Коробка запечатана. Это отрывок."></div></div>
        <a href="${secondPage.href}">2</a>`;
      const result = await read(search, body, 'search');
      assert.deepEqual(result, { next: secondPage.href, entries: [{ title, price: 59990, state: 'Новый, 6.78″', url: `${listing.href}?context=example`, place: 'Казань',
        description: 'Коробка запечатана. Это отрывок.' }] });
      assert.equal(await read(secondPage, body, 'search'), undefined);
    });

    await t.test('reads the catalog after a redirect without the original query or the main landmark', async () => {
      const redirected = new URL('/kazan/telefony?context=example', search);
      const next = new URL(redirected);
      next.searchParams.set('p', '2');
      const body = `<h1>Мобильные телефоны</h1></main><div data-marker="catalog-serp"><div data-marker="item">
        <h2 itemprop="name"><a href="${listing.href}">${title}</a></h2>
        <span data-marker="item-specific-params">Новый</span>
        <meta itemprop="priceCurrency" content="RUB"><meta itemprop="price" content="59990">
        <a href="${next.href}">2</a></div></div>`;
      const result = await read(redirected, body, 'search');
      assert.equal(result.entries[0].price, 59990);
      assert.equal(result.entries[0].url, listing.href);
      assert.equal(result.next, next.href);
      const unpriced = await read(redirected, body.replace('<meta itemprop="price" content="59990">', ''), 'search');
      assert.equal(unpriced.entries[0].price, null);
    });

    const details = `<h1>${title}</h1><meta itemprop="priceCurrency" content="RUB"><meta itemprop="price" content="59990">
      <span data-marker="item-view/item-price">59&nbsp;990</span>
      <ul class="params-paramsList-test"><li>Состояние: Новое</li><li>Встроенная память: 512 ГБ</li></ul>
      <div data-marker="item-view/item-description"><p>Коробка не вскрывалась. Китайская версия.</p></div>`;
    await t.test('accepts a verified sealed phone and uses the detailed price', async () => {
      const row = await read(listing, details, 'card');
      const offer = resaleOffer({ ...row, url: listing.href }, { ...defaultProduct, version: 'CN' });
      assert.equal(offer.price, 59990);
      assert.equal(row.storage, '512 ГБ');
    });

    await t.test('rejects a conflicting price and an opened or used item', async () => {
      assert.equal(await read(listing, details.replace('content="59990"', 'content="12999"'), 'card'), undefined);
      for (const html of [details.replace('Новое', 'Отличное'), details.replace('не вскрывалась', 'вскрывалась для проверки')]) {
        const row = await read(listing, html, 'card');
        assert.equal(resaleOffer({ ...row, url: listing.href }, defaultProduct), null);
      }
    });

    await t.test('follows a canonical listing slug only when the listing ID is the same', async () => {
      const canonical = new URL('/kazan/telefony/vivo_x300_pro_970001017', search);
      assert.equal((await read(canonical, details, 'card', '1', listing.pathname)).price, 59990);
      canonical.pathname = canonical.pathname.replace('970001017', '970001018');
      assert.equal(await read(canonical, details, 'card', '1', listing.pathname), undefined);
    });

    await t.test('reads a non-phone listing and its like-new description', async () => {
      const item = new URL('/ryazan/bytovaya_tehnika/pylesos_970001017', search);
      const body = `<h1>Пылесос</h1><p data-marker="item-view/price-value">6 500 ₽</p>
        <div data-marker="item-view/item-params-list">Состояние: Б/у</div>
        <div data-marker="item-view/item-description"><p>Пылесос с насадками.</p><p>Состояние нового.</p></div>`;
      const card = await read(item, body, 'goods-card');
      assert.equal(card.state, 'Б/у');
      assert.equal(card.price, 6500);
      assert.match(card.description, /Состояние нового/);
      assert.equal(await read(item, body, 'card'), undefined);
    });

    await t.test('selects the marketplace’s New filter and reports its checked state', async () => {
      await page.goto(search.href);
      await page.setContent(`<meta charset="utf-8"><main><h1>Пылесосы</h1>
        <aside><div><h3>Состояние</h3><label><input id="condition-new" type="checkbox">Новое</label></div></aside>
        <div data-marker="catalog-serp"><div data-marker="item"><h2><a href="${listing.href}">${title}</a></h2></div></div></main>`);
      const readMode = mode => page.evaluate(({ source, mode }) => new Function(`return (${source})`)()(mode, '', '1'),
        { source: String(inspectResalePage), mode });
      assert.equal((await readMode('goods-search')).newOnly, false);
      assert.deepEqual(await readMode('goods-filter-new'), { requested: true });
      assert.equal(await page.locator('#condition-new').isChecked(), true);
      assert.equal((await readMode('goods-search')).newOnly, true);
    });

    await t.test('distinguishes a protection page and a sold listing from an empty search', async () => {
      assert.deepEqual(await read(search, '<h1>Проверяем браузер</h1>', 'search'), { blocked: true });
      assert.deepEqual(await read(listing, '<h1>Объявление в архиве</h1>', 'card'), { unavailable: true });
      assert.deepEqual(await read(search, '<h1>Ничего не найдено</h1>', 'search'), { entries: [] });
    });
  } finally { await browser.close(); }
});
