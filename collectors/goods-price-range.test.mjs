import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { goodsLookup, pickGoodsCards } from '../extensions/price-check/goods.mjs';
import { alarmPrefix, createMonitor, watchKey } from '../extensions/price-check/monitor.mjs';
import { telegramDigest } from '../extensions/price-check/telegram.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SALESON_PLAYWRIGHT_PATH || 'playwright');
const root = new URL('../extensions/price-check/', import.meta.url);

test('goods search prefers listings in range but retains other possible matches', () => {
  const title = 'Huawei Watch Fit 9';
  const entries = [1000, 9000, 7000, 6299, null].map((price, i) => ({ title, price, url: String(i), fromPriceSort: true }));
  const pick = (range, limit) => pickGoodsCards(entries, { ...goodsLookup(title), ...range }, url => url, limit);
  assert.deepEqual(pick({}, 2), ['0', '1']);
  assert.deepEqual(pick({ minimumPrice: 6299, maximumPrice: 7000 }, 2), ['2', '3']);
  assert.deepEqual(pick({ maximumPrice: 6299 }, 2), ['0', '3']);
  assert.deepEqual(pick({ minimumPrice: 7000 }, 2), ['1', '2']);
  assert.equal(pick({ minimumPrice: 6299, maximumPrice: 6299 }, 5).length, 5);
});

test('goods watch uses its saved range and suppresses repeat alerts for the same price', async () => {
  let watches = [];
  let price = 5000;
  const alarms = new Map();
  const notifications = [];
  const messages = [];
  const api = {
    storage: { local: { get: async key => ({ [key]: structuredClone(watches) }),
      set: async data => { watches = structuredClone(data[watchKey]); } } },
    alarms: { get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value),
      clear: async name => alarms.delete(name) },
    notifications: { getPermissionLevel: async () => 'granted', create: async (_, options) => notifications.push(options) },
  };
  const telegram = { state: async () => ({ id: 'test', enabled: true }),
    send: async (_, settings, rows) => messages.push(telegramDigest(settings, rows)) };
  const monitor = createMonitor(api, undefined, telegram, async settings => ({
    query: settings.query, checkedAt: Date.now(), coverage: [],
    rows: [{ url: 'https://www.ozon.ru/product/42/', title: settings.query, source: 'Ozon', best: { price }, duty: null }],
  }));
  const input = { kind: 'goods', query: 'Тестовый товар', minimumPrice: 3000, maximumPrice: 5000, interval: 15 };
  await assert.rejects(monitor.save({ ...input, minimumPrice: null, maximumPrice: null }), /Укажите цену/);
  await assert.rejects(monitor.save({ ...input, minimumPrice: 5100 }), /диапазон/);
  const watch = await monitor.save(input);
  await monitor.runWatch(watch.id);
  assert.equal(alarms.get(alarmPrefix + watch.id).periodInMinutes, 15);
  assert.equal(notifications.length, 1);
  assert.match(messages[0].html, /Тестовый товар/);
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  price = 2999;
  await monitor.runWatch(watch.id);
  assert.equal(watches[0].lastRun.matches, 0);
  price = 3000;
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 2);
  assert.equal(messages.length, 2);
  assert.equal(watches[0].lastAlert.results.rows[0].best.price, 3000);
  const savedAgain = await monitor.save({ ...input, query: '  ТЕСТОВЫЙ ТОВАР  ' });
  assert.equal(savedAgain.id, watch.id);
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 2);
});

test('goods price inputs filter live and final prices, preserve limits and reset locally', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'saleson.test') return route.abort();
      const path = fileURLToPath(new URL(url.pathname.slice(1), root));
      return route.fulfill({ path, ...(path.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}) });
    });
    await page.addInitScript(() => {
      window.scans = [];
      window.openedTabs = [];
      window.closedTabs = [];
      window.savedWatches = [];
      const watches = Array.from({ length: 5 }, (_, i) => ({ id: String(i), enabled: true, settings: {
        product: { brand: 'vivo', model: `X300 Pro ${i}`, storage: 512, version: 'any' },
        threshold: 50000, basis: 'phone', city: 'Рязань',
      } }));
      window.watches = watches;
      const watchKey = 'saleson-watches';
      const rows = ['Новое', 'Б/у', 'Отличное', 'Новое'].map((state, index) => ({
        title: `Watch ${index}`, url: `https://www.avito.ru/ryazan/chasy_i_ukrasheniya/watch_${970001017 + index}`,
        price: 6100 + 100 * index, state, place: 'Рязань',
      }));
      let avitoTab;
      let newFilter = false;
      Object.assign(window.chrome, {
        storage: { local: { get: async key => key === watchKey ? { [key]: watches } : {} },
          onChanged: { addListener(fn) { window.updateWatches = next => fn({ [watchKey]: { newValue: next } }, 'local'); } } },
        alarms: { getAll: async () => [] },
        permissions: { request: async () => true },
        tabs: {
          getCurrent: async () => ({ id: 7 }),
          create: async tab => { window.openedTabs.push(tab); avitoTab = { ...tab, id: 8 }; return avitoTab; },
          get: async () => avitoTab,
          update: async (_, { url }) => { avitoTab.url = url; return avitoTab; },
          remove: async id => { window.closedTabs.push(id); },
        },
        scripting: { executeScript: async ({ args: [mode] }) => {
          if (mode === 'goods-filter-new') {
            newFilter = true;
            return [{ result: { requested: true } }];
          }
          if (mode === 'goods-search') return [{ result: { newOnly: newFilter, entries: newFilter ? [{ ...rows[0], state: '' }, rows[3]] : rows.slice(1) } }];
          return [{ result: {
            ...rows.find(row => row.url === avitoTab.url),
            ...(avitoTab.url.endsWith('970001017') ? { state: '' } : {}),
            ...(avitoTab.url.endsWith('970001018') ? { description: 'Состояние нового. Без следов эксплуатации.' } : {}),
            ...(avitoTab.url.endsWith('970001020') ? { price: 7500 } : {}),
          } }];
        } },
        runtime: {
          getManifest: () => ({ version: 'test' }),
          sendMessage: async message => {
            if (message.type === 'save') window.savedWatches.push(message.settings);
            return { value: {} };
          },
          connect() {
            let send;
            return {
              onMessage: { addListener: fn => { send = fn; } }, onDisconnect: { addListener() {} }, disconnect() {},
              postMessage({ settings }) {
                window.scans.push(settings);
                const rows = [6299, 6500.25, 8004].map((price, idx) => ({
                  title: 'Watch ' + idx, source: 'Ozon', url: 'https://www.ozon.ru/product/' + idx + '/',
                  price: price + 250, best: { price, condition: 'С банками Ozon' }, duty: 300, shipping: 100,
                }));
                send({ type: 'partial', value: { query: settings.query, rows: rows.slice(0, 2), coverage: [] } });
                window.finishScan = () => send({ type: 'result', value: { query: settings.query, rows,
                  checkedAt: Date.now(), coverage: [{ source: 'Ozon', matched: 3, attempted: 3 }] } });
              },
            };
          },
        },
      });
    });
    await page.goto('http://saleson.test/index.html');
    await page.waitForFunction(() => {
      const watches = document.querySelector('#watches');
      const [, , , fourth, fifth] = watches.children;
      const bottom = watches.getBoundingClientRect().bottom;
      return fifth && fourth.getBoundingClientRect().bottom <= bottom + 1 && fifth.getBoundingClientRect().bottom > bottom;
    });
    await page.evaluate(() => window.updateWatches(window.watches.slice(0, 2)));
    assert.equal(await page.locator('#watches').evaluate(list => list.clientHeight === list.scrollHeight), true);
    await page.locator('#goods-tab').click();
    const min = page.locator('#goods-min-price'), max = page.locator('#goods-max-price');
    const run = page.locator('#goods-run');
    const titles = () => page.locator('#goods-rows a').allTextContents();
    await page.locator('#goods-query').fill('Watch');
    await min.fill('7000');
    await max.fill('6299');
    await run.click();
    assert.equal(await page.evaluate(() => window.scans.length), 0);
    assert.match(await page.locator('#goods-price-error').textContent(), /Максимальная/);
    await min.fill('-2');
    assert.equal(await min.evaluate(node => node.validity.valid), false);
    await min.fill('6299');
    await run.click();
    assert.deepEqual(await titles(), ['Watch 0']);
    assert.deepEqual(await page.evaluate(() => window.scans.map(s => [s.minimumPrice, s.maximumPrice])), [[6299, 6299]]);
    await max.fill('');
    assert.deepEqual(await titles(), ['Watch 0', 'Watch 1']);
    await min.fill('6500.25');
    await page.evaluate(() => window.finishScan());
    assert.deepEqual(await titles(), ['Watch 1', 'Watch 2']);
    await min.fill('');
    await max.fill('0');
    assert.deepEqual(await titles(), []);
    assert.match(await page.locator('#goods-summary').textContent(), /0 из 3/);
    await max.fill('6500.25');
    assert.deepEqual(await titles(), ['Watch 0', 'Watch 1']);
    for (const width of [1280, 901, 805, 641, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.locator('#goods-panel').evaluate(panel => panel.scrollWidth - panel.clientWidth);
      assert.ok(overflow <= 1, 'panel overflow at ' + width + ': ' + overflow);
    }
    await page.locator('#goods-reset-price').click();
    assert.deepEqual(await titles(), ['Watch 0', 'Watch 1', 'Watch 2']);
    assert.equal(await page.evaluate(() => window.scans.length), 1);
    await min.fill('6000');
    await max.fill('7000');
    await page.locator('#goods-avito').click();
    const [opened] = await page.evaluate(() => window.openedTabs.map(tab => tab.url));
    const avito = new URL(opened);
    assert.equal(avito.hostname, 'www.avito.ru');
    assert.equal(avito.searchParams.get('q'), 'Watch');
    assert.equal(avito.searchParams.get('pmin'), '6000');
    assert.equal(avito.searchParams.get('pmax'), '7000');
    await page.getByText('«Watch» · найдено 2', { exact: true }).waitFor();
    assert.deepEqual(await page.locator('#goods-avito-rows a').allTextContents(), ['Watch 0', 'Watch 1']);
    assert.deepEqual(await page.locator('#goods-avito-rows td:last-child').allTextContents(), ['Новый', 'Б/у · как новый']);
    assert.deepEqual(await page.evaluate(() => window.closedTabs), [8]);
    assert.deepEqual(await page.evaluate(() => [window.openedTabs[0].active, window.openedTabs[0].openerTabId]), [true, 7]);
    await page.locator('#goods-watch').check();
    await page.locator('#goods-interval').selectOption('15');
    await run.click();
    assert.deepEqual(await page.evaluate(() => window.savedWatches), [
      { kind: 'goods', query: 'Watch', city: '', minimumPrice: 6000, maximumPrice: 7000, interval: 15 },
    ]);
    assert.equal(await page.evaluate(() => window.scans.length), 1);
    await page.reload();
    await page.locator('#goods-tab').click();
    assert.equal(await min.inputValue(), '6000');
    assert.equal(await max.inputValue(), '7000');
    assert.notEqual(await page.locator('#scan [name="minimumPrice"]').inputValue(), '6000');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
