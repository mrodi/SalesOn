import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { goodsLookup, pickGoodsCards } from '../extensions/price-check/goods.mjs';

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
      Object.assign(window.chrome, {
        storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
        alarms: { getAll: async () => [] },
        runtime: {
          getManifest: () => ({ version: 'test' }),
          sendMessage: async () => ({ value: {} }),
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
    await page.reload();
    await page.locator('#goods-tab').click();
    assert.equal(await min.inputValue(), '6000');
    assert.equal(await max.inputValue(), '7000');
    assert.notEqual(await page.locator('#scan [name="minimumPrice"]').inputValue(), '6000');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
