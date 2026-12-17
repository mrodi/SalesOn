import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { resaleOffer, searchResale } from '../extensions/price-check/resale.mjs';
import { scanMarket, scanPrices, scanShop } from '../extensions/price-check/browser.mjs';
import { defaultProduct, matchesProduct } from '../extensions/price-check/catalog.mjs';
import { goodsLookup } from '../extensions/price-check/goods.mjs';
import { cardLink, groupOffers, makeComparison, marketplaces, offerRowKey, pickCandidates, ratingLabel, searchLinks } from '../extensions/price-check/market.mjs';
import { productKey, recordPrices, withHistory } from '../extensions/price-check/history.mjs';
import { alarmPrefix, alertPrefix, collectGoods, createMonitor, settingsOf, watchKey } from '../extensions/price-check/monitor.mjs';
import { shopLink, shopSettings } from '../extensions/price-check/shops.mjs';
import { createTelegram } from '../extensions/price-check/telegram.mjs';

const input = JSON.parse(await readFile(new URL('./fixtures/price-comparison.json', import.meta.url), 'utf8'));
const { captures, city, threshold } = input;

test('matches goods by model, normalized capacity and requested specifications', () => {
  const wd = goodsLookup('WD Black SN7100 1 ТБ');
  const title = 'SSD Western Digital Black SN-7100 1000 GB';
  assert.equal(wd.matches(title), true);
  assert.equal(wd.matches('SN7100 1TB Внутренний SSD M.2 NVMe PCIE4.0 1 ТБ Western Digital'), true);
  assert.equal(wd.matches(title.replace('1000 GB', '1024ГБ')), true);
  assert.equal(wd.matches(title.replace('1000 GB', '2 ТБ')), false);
  assert.equal(wd.matches(title.replace('7100', '7700')), false);
  assert.equal(wd.matches(`Радиатор для ${title}`), false);
  assert.equal(goodsLookup('SSD SN7100 1 ТБ M.2').matches('SSD SN7100', 'Ёмкость 1TB, Форм-фактор M.2'), true);
  assert.equal(goodsLookup('SSD SN7100 1 ТБ M.2').matches('SSD SN7100', 'Ёмкость 2TB, Форм-фактор M.2'), false);
  assert.equal(goodsLookup('SN7100 PCIe 4.0').matches('SN7100 NVMe PCIE4.0'), true);
  assert.equal(goodsLookup('Зарядное устройство 65 Вт').matches('Зарядное устройство, 65 Вт'), true);
  assert.throws(() => goodsLookup('   '), /название товара/u);
  const fit = goodsLookup('Смарт-часы Huawei Watch FIT9');
  assert.equal(fit.matches('HUAWEI WATCH FIT 9 Умные часы, 46мм, серые'), true);
  assert.equal(fit.matches('Часы Хуавей Фит 9'), true);
  assert.equal(fit.matches('Huawei Watch Fit 9 Pro'), false);
  assert.equal(fit.matches('Huawei Watch Fit9Pro'), false);
  assert.equal(fit.matches('Ремешок для Huawei Watch Fit 9'), false);
  assert.equal(fit.matches('Силиконовый ремешок Huawei Watch Fit9'), false);
});

test('checks matching SSD cards and streams verified prices without requiring phone attributes', async () => {
  const tab = { id: 61, status: 'complete' };
  const visited = [];
  const closed = [];
  const updates = [];
  const wb = id => `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
  const title = 'SSD Western Digital Black SN-7100 1000 GB';
  const entries = [
    { title, url: wb(123), price: 10500 },
    { title: title.replace('1000 GB', '2 TB'), url: wb(456), price: 7200 },
    { title: `Радиатор для ${title}`, url: wb(789), price: 700 },
    { title, url: wb(124), price: 11200 },
  ];
  const goto = url => { tab.url = url; visited.push(url); return tab; };
  globalThis.chrome = {
    storage: { local: { get: async key => key === 'saleson-disabled-shops' ? { [key]: ['ozon', 'ali', 'market'] } : {} } },
    tabs: { create: ({ url }) => goto(url), update: (_, { url }) => goto(url), get: () => tab, remove: async id => { closed.push(id); } },
    scripting: { executeScript: async ({ args: [mode] }) => {
      if (mode === 'search') return [{ result: { entries } }];
      assert.equal(mode, 'card');
      const current = tab.url === wb(123) ? '10 380 ₽' : '9 900 ₽';
      const cardTitle = 'SN7100 1TB Внутренний SSD M.2 NVMe PCIE4.0 1 ТБ';
      return [{ result: { title: cardTitle, brand: 'Western Digital', url: tab.url,
        lines: [cardTitle, current, 'В корзину'], wbPricing: { current, labels: 'С WB Кошельком' } } }];
    } },
  };
  try {
    const result = await collectGoods({ query: 'WD Black SN7100 1 ТБ', city }, undefined, undefined, list => updates.push(list.rows));
    assert.equal(new URL(visited[0]).searchParams.get('search'), 'WD Black SN7100 1 ТБ');
    assert.equal(new URL(visited[1]).searchParams.get('sort'), 'priceup');
    assert.deepEqual(visited.slice(2), [wb(123), wb(124)]);
    assert.deepEqual(updates.map(rows => rows.length), [1, 2]);
    assert.deepEqual(result.rows.map(row => [row.url, row.best.price, row.best.condition]),
      [[wb(124), 9900, 'WB Кошелёк'], [wb(123), 10380, 'WB Кошелёк']]);
    assert.equal(result.coverage[0].matched, 2);
    assert.deepEqual(closed, [tab.id]);
  } finally { delete globalThis.chrome; }
});

test('finds cheaper smart watches using price-sorted Ozon and Wildberries searches and linked variants', async () => {
  const ozon = id => `https://www.ozon.ru/product/${id}/`;
  const wb = id => `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
  const title = 'HUAWEI WATCH FIT 9 Умные часы';
  const grey = ozon(970001036);
  const violet = ozon(970001028);
  const cheapWb = wb(123);
  const purchases = new Map([
    [grey, { title, lines: [title, '7 127 ₽', 'С банками', '7 199 ₽ 14 999 ₽', 'С другими банками', 'Без пошлины', 'В корзину'],
      ozonVariants: [{ url: violet, label: 'Светло-фиолетовый' }] }],
    [violet, { title: 'HUAWEI Смарт-часы WATCH FIT 9, Светло-фиолетовый',
      lines: [title, '6 990 ₽', 'Без пошлины', 'В корзину'] }],
    [cheapWb, { title: 'Смарт-часы WATCH FIT 9', brand: 'Huawei',
      lines: ['Смарт-часы WATCH FIT 9', '7 691 ₽', 'В корзину'], wbPricing: { current: '7 691 ₽' } }],
    [wb(124), { title, lines: [title, '8 500 ₽', 'В корзину'] }],
    [ozon(100), { title, lines: [title, '12 000 ₽', 'Без пошлины', 'В корзину'] }],
    [wb(100), { title, lines: [title, '11 000 ₽', 'В корзину'] }],
  ]);
  const tabs = new Map();
  const searches = [];
  globalThis.chrome = {
    storage: { local: { get: async key => key === 'saleson-disabled-shops' ? { [key]: ['ali', 'market'] } : {} } },
    tabs: {
      create: async ({ url }) => {
        const tab = { id: tabs.size + 1, url, status: 'complete' };
        tabs.set(tab.id, tab);
        searches.push(url);
        return tab;
      },
      update: async (id, { url }) => {
        const tab = tabs.get(id);
        tab.url = url;
        if (!purchases.has(url)) searches.push(url);
        return tab;
      },
      get: async id => tabs.get(id), remove: async () => {},
    },
    scripting: { executeScript: async ({ target, args: [mode, source] }) => {
      const { url } = tabs.get(target.tabId);
      if (mode === 'card') return [{ result: { ...purchases.get(url), url } }];
      assert.equal(mode, 'search');
      const search = new URL(url);
      const sorted = search.searchParams.has(source === 'wb' ? 'sort' : 'sorting');
      const pageTwo = search.searchParams.get('page') === '2';
      const link = source === 'wb' ? pageTwo ? wb(124) : sorted ? cheapWb : wb(100) : sorted ? grey : ozon(100);
      let next;
      if (source === 'wb' && sorted && !pageTwo) {
        search.searchParams.set('page', '2');
        next = search.href;
      }
      return [{ result: { entries: [{ title, url: link, price: sorted ? null : 12000 }], next } }];
    } },
  };
  try {
    const result = await collectGoods({ query: 'Huawei Watch Fit 9', city });
    assert.equal(searches.some(url => new URL(url).searchParams.get('sort') === 'priceup'), true);
    assert.equal(searches.some(url => new URL(url).searchParams.get('sorting') === 'price'), true);
    assert.deepEqual(result.rows.slice(0, 3).map(row => [row.url, row.best.price]), [[violet, 6990], [grey, 7127], [cheapWb, 7691]]);
    assert.equal(result.rows.some(row => row.url === wb(124)), true);
  } finally { delete globalThis.chrome; }
});

test('prioritizes the black Watch Fit 9 variant behind unrelated color links and keeps Ozon navigation context', async () => {
  const ozon = slug => `https://www.ozon.ru/product/${slug}/`;
  const search = 'https://www.ozon.ru/search/?text=Huawei+WATCH+FIT+9';
  const category = 'https://www.ozon.ru/category/umnye-chasy-15516/huawei-970001037/?brand_was_predicted=true&text=Huawei+WATCH+FIT+9';
  const sortedCategory = `${category}&sorting=price`;
  const grey = ozon('huawei-watch-fit-9-umnye-chasy-46mm-serye-970001036');
  const violet = ozon('huawei-smart-chasy-watch-fit-9-svetlo-fioletovyy-970001028');
  const violetResult = `${violet}?at=visible-search-link`;
  const black = ozon('huawei-smart-chasy-watch-fit-9-chernyy-tsvet-970001027');
  const blackVariant = `${black}?from_sku=970001028&oos_search=false`;
  const title = 'HUAWEI Смарт-часы WATCH FIT 9';
  const variants = [
    ...[970001038, 970001039, 970001040, 970001041].map(id => ({ url: ozon(`huawei-smart-chasy-watch-fit-9-pro-${id}`) })),
    { url: blackVariant, label: 'чёрный цвет' },
  ];
  const tab = { id: 64, status: 'complete' };
  const visits = [];
  let sortedReads = 0;
  const goto = url => { tab.url = url; visits.push(url); return tab; };
  globalThis.chrome = {
    storage: { local: { get: async key => key === 'saleson-disabled-shops' ? { [key]: ['wb', 'ali', 'market'] } : {} } },
    tabs: { create: ({ url }) => goto(url), update: (_, { url }) => goto(url), get: () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      if (mode === 'search') {
        const sorted = tab.url === sortedCategory && ++sortedReads > 2;
        return [{ result: sorted ? { url: sortedCategory, entries: [{ title, url: violetResult, price: 7922 }] }
          : { url: category, entries: [{ title, url: grey, price: 7081 }] } }];
      }
      if (tab.url === grey) return [{ result: { title, url: grey, lines: [title, '7 081 ₽', 'Без пошлины', 'В корзину'] } }];
      if (tab.url === violetResult) return [{ result: { title, url: violet, ozonVariants: variants,
        lines: [title, '7 922 ₽', 'С банками', 'Без пошлины', 'В корзину'] } }];
      if (tab.url === blackVariant) return [{ result: { title, url: tab.url,
        lines: [title, '6 288 ₽', 'С банками', '6 525 ₽', '31 882 ₽', 'С другими банками', 'Без пошлины', 'В корзину'],
        ozonSellerFloor: 7081 } }];
      throw new Error(`Unexpected card ${tab.url}`);
    } },
  };
  try {
    const result = await collectGoods({ query: 'Huawei WATCH FIT 9', city });
    assert.deepEqual(visits, [search, sortedCategory, violetResult, grey, blackVariant]);
    assert.deepEqual(result.rows.map(row => [row.url, row.best.price, row.price]), [[black, 6288, 6525], [grey, 7081, 7081], [violet, 7922, 7922]]);
    assert.equal(result.coverage[0].blocked, 0);
  } finally { delete globalThis.chrome; }
});

test('finds a cheaper Ozon goods SKU exposed only by another seller and verifies its price', async () => {
  const ozon = id => `https://www.ozon.ru/product/${id}/`;
  const grey = ozon(970001036);
  const sold = ozon(970001042);
  const violet = ozon(970001028);
  const pro = ozon(970001043);
  const title = 'HUAWEI Смарт-часы WATCH FIT 9';
  const tab = { id: 71, status: 'complete' };
  const offers = new Map([
    [grey, { title, lines: [title, '7 127 ₽', 'С банками', 'Без пошлины', 'В корзину'], ozonSellerFloor: 7300 }],
    [sold, { title, lines: [title, 'Не доставляется в ваш регион', 'Есть дешевле', 'от 6 000 ₽'], ozonSellerFloor: 6000 }],
    [pro, { title: `${title} Pro`, lines: [`${title} Pro`, '6 000 ₽', 'Без пошлины', 'В корзину'] }],
    [violet, { title: `${title}, Светло-фиолетовый`,
      lines: [`${title}, Светло-фиолетовый`, '6 100 ₽', 'С банками', '6 300 ₽', 'С другими банками', 'Без пошлины', 'В корзину'] }],
  ]);
  const entries = [{ title, url: grey, price: 7127 }, { title, url: sold, price: null }];
  const visits = [];
  const opened = [];
  const goto = url => { tab.url = url; visits.push(url); return tab; };
  globalThis.chrome = {
    storage: { local: { get: async key => key === 'saleson-disabled-shops' ? { [key]: ['wb', 'ali', 'market'] } : {} } },
    tabs: { create: ({ url }) => goto(url), update: (_, { url }) => goto(url), get: () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      if (mode === 'search') return [{ result: { entries } }];
      if (mode === 'card') return [{ result: { ...offers.get(tab.url), url: tab.url } }];
      if (mode === 'open-ozon-sellers') { opened.push(tab.url); return [{ result: true }]; }
      assert.equal(mode, 'ozon-sellers');
      return [{ result: { url: tab.url, panelOpen: true, sellers: [
        { offerUrl: pro, price: 6000 }, { offerUrl: violet, price: 6150 }, { sellerUrl: 'https://www.ozon.ru/seller/123/', price: 6000 },
      ] } }];
    } },
  };
  try {
    const result = await collectGoods({ query: 'Huawei Watch Fit 9', city });
    assert.deepEqual(opened, [sold]);
    assert.equal(visits.filter(url => url === violet).length, 1);
    assert.deepEqual(result.rows.map(row => [row.url, row.best.price, row.best.condition]),
      [[violet, 6100, 'С банками Ozon'], [grey, 7127, 'С банками Ozon']]);
  } finally { delete globalThis.chrome; }
});

test('uses resale listings only for new sealed phones matching the selected variant', () => {
  const product = { brand: 'vivo', model: 'X300 Pro', storage: 512, version: 'any' };
  const parse = (overrides = {}, version = 'any') => resaleOffer({ title: 'vivo X300 Pro, 12/512 ГБ',
    url: 'https://avito.ru/kazan/telefony/vivo_x300_pro_12512_gb_970001017?tracking=foo',
    price: 62000, state: 'Новый', place: 'Красноярск', description: 'Коробка не вскрывалась.', ...overrides }, { ...product, version });
  assert.equal(parse().price, 62000);
  assert.equal(parse().url, 'https://www.avito.ru/kazan/telefony/vivo_x300_pro_12512_gb_970001017');
  assert.equal(parse({ state: 'Новое', description: 'Новый нераспакованный телефон.' }).price, 62000);
  assert.equal(parse({ state: '', description: 'Абсолютно новый. 100% оригинал. Коробка не открывалась. Можно вскрыть при встрече.' }).price, 62000);
  assert.equal(parse({ description: 'Коpобкa зaпечaтaнa. Версия китайская.' }, 'CN').version, 'CN');
  assert.equal(parse({ description: 'Коробка запечатана. Версия для Китая. Есть Ростест отдельно.' }, 'CN').version, 'CN');
  assert.equal(parse({ description: 'Коробка в заводских пломбах. Версия ЕАС.' }, 'RU').version, 'RU');
  assert.equal(parse({ description: 'Без вскрытия. Версия для Китая. Маркировка EAC.' }, 'RU'), null);
  assert.equal(parse({ title: 'vivo X300 Pro', storage: '512 GB' }).price, 62000);
  assert.equal(parse({}, 'RU'), null);
  for (const change of [
    { url: 'https://example.com/kazan/telefony/vivo_x300_pro_970001017' },
    { url: 'https://www.avito.ru/kazan/aksessuary/vivo_x300_pro_970001017' },
    { description: 'Новый телефон в заводской упаковке.' },
    { description: 'Абсолютно новый. Коробка вскрывалась для проверки. Заводские пломбы.' },
    { description: 'Запечатан. Цена за бронь.' },
    { unavailable: true },
    { title: 'vivo X300 Pro, 12/256 ГБ' },
    { storage: '256 GB' },
    { description: 'Новый и запечатанный. Встроенная память: 256 ГБ.' },
    { title: 'vivo X300 Ultra, 12/512 ГБ' },
    { state: 'Б/у' },
  ]) assert.equal(parse(change), null);
});

test('reads the public resale search and rechecks the lowest matching cards in a fresh tab', async () => {
  const title = 'vivo X300 Pro, 12/512 ГБ';
  const low = 'https://www.avito.ru/kazan/telefony/vivo_x300_pro_970001017';
  const high = 'https://www.avito.ru/moskva/telefony/vivo_x300_pro_970001018';
  let url;
  const visited = [];
  const removed = [];
  const api = {
    tabs: {
      async getCurrent() { return { id: 7 }; },
      async create(options) {
        url = options.url;
        assert.equal(options.active, true);
        assert.equal(options.openerTabId, 7);
        return { id: 8 };
      },
      async get(id) {
        assert.equal(id, 8);
        return { url, pendingUrl: url, status: 'loading' };
      },
      async update(id, options) {
        assert.equal(id, 8);
        assert.equal(options.active, undefined);
        url = options.url;
        visited.push(url);
      },
      async remove(id) { removed.push(id); },
    },
    scripting: {
      async executeScript({ args: [mode, path, pageNumber] }) {
        const page = new URL(url);
        assert.equal(path, page.pathname);
        if (mode === 'search') {
          assert.equal(page.searchParams.get('q'), 'vivo X300 Pro 512 ГБ');
          if (pageNumber === '2') return [{ result: { entries: [{ title, url: low, price: 59000 }] } }];
          page.searchParams.set('p', '2');
          return [{ result: { next: page.href, entries: [{ title, url: high, price: 60000, state: 'Новый, 6.78″' },
            { title: 'vivo X300 Ultra, 12/512 ГБ', url: 'https://www.avito.ru/kazan/telefony/vivo_x300_ultra_970001044', price: 50000 },
            { title, url: 'https://www.avito.ru/kazan/telefony/vivo_x300_pro_970001045', price: 49000, state: 'Отличное' }] } }];
        }
        return [{ result: url === low ? { unavailable: true }
          : { title, price: 62000, description: 'Коробка запечатана, CN.' } }];
      },
    },
  };
  const result = await searchResale(api, { ...defaultProduct, version: 'CN' }, new AbortController().signal);
  assert.equal(new URL(visited[0]).searchParams.get('p'), '2');
  assert.deepEqual(visited.slice(1), [low, high]);
  assert.deepEqual(removed, [8]);
  assert.equal(result.checked, 2);
  assert.equal(result.pages, 2);
  assert.deepEqual(result.offers.map(offer => offer.price), [62000]);
});

test('searches separately for sealed Rostest phones on Avito and prioritizes version evidence', async () => {
  const title = 'vivo X300 Pro, 12/512 ГБ';
  const prefix = 'https://www.avito.ru/kazan/telefony/vivo_x300_pro_';
  const rostest = `${prefix}970001046`;
  const ordinary = Array.from({ length: 10 }, (_, index) => ({
    url: `${prefix}${970001047 + index}`, title: `${title}, китайская версия`, price: 50000 + index, state: 'Новый',
  }));
  const queries = [];
  const checked = [];
  let url;
  const api = {
    tabs: {
      async getCurrent() { return { id: 7 }; },
      async create(options) { url = options.url; return { id: 8 }; },
      async get() { return { url }; },
      async update(id, options) { url = options.url; },
      async remove() {},
    },
    scripting: {
      async executeScript({ args: [mode] }) {
        if (mode === 'search') {
          const query = new URL(url).searchParams.get('q');
          queries.push(query);
          return [{ result: { entries: query.endsWith('EAC') ? [...ordinary,
            { url: rostest, title, description: 'Версия ЕАС', price: 68000, state: 'Новый' }] : [] } }];
        }
        checked.push(url);
        return [{ result: { title, price: 68000, state: 'Новый', description: url === rostest
          ? 'Устройство в заводских пломбах. Версия ЕАС.' : 'Запечатан. Китайская версия.' } }];
      },
    },
  };
  const result = await searchResale(api, { ...defaultProduct, version: 'RU' }, new AbortController().signal);
  assert.deepEqual(queries, ['vivo X300 Pro 512 ГБ Ростест', 'vivo X300 Pro 512 ГБ EAC']);
  assert.equal(checked[0], rostest);
  assert.deepEqual(result.offers.map(row => [row.url, row.version, row.price]), [[rostest, 'RU', 68000]]);
});

test('checks the first Avito Pixel 11 Pro result even if cheaper listings fill the limit', async () => {
  const product = { brand: 'Google', model: 'Pixel 11 Pro', storage: 512, version: 'any' };
  const title = 'Google Pixel 11 Pro, 512 ГБ, 2 SIM';
  const prefix = 'https://www.avito.ru/kazan/telefony/google_pixel_11_pro_';
  const first = `${prefix}970001046`;
  const cheaper = Array.from({ length: 10 }, (_, index) => ({
    url: `${prefix}${970001047 + index}`, title, price: 60000 + index, state: 'Новый',
  }));
  let url;
  const visited = [];
  const api = {
    tabs: {
      async getCurrent() { return { id: 7 }; },
      async create(options) { url = options.url; return { id: 8 }; },
      async get() { return { url }; },
      async update(id, options) { url = options.url; visited.push(url); },
      async remove() {},
    },
    scripting: {
      async executeScript({ args: [mode] }) {
        if (mode === 'search') return [{ result: { entries: [{ title, url: first, price: 75000 }, ...cheaper] } }];
        return [{ result: url === first ? { title, price: 75000,
          description: 'Абсолютно новый. 100% оригинал. Запечатанный. Можно вскрыть при встрече.' }
          : { title, price: 60000, state: 'Новый', description: 'Новый телефон в заводской упаковке.' } }];
      },
    },
  };
  const result = await searchResale(api, product, new AbortController().signal);
  assert.equal(visited.length, 10);
  assert.deepEqual(result.offers.map(offer => [offer.url, offer.price]), [[first, 75000]]);
  assert.deepEqual(result.rejections, [{ reason: 'запечатанная упаковка не подтверждена', count: 9 }]);
});

test('builds the table from synthetic examples for all four marketplaces', () => {
  const { rows } = makeComparison(captures, city, threshold);
  const offer = id => rows.find(row => row.url.includes(id));
  assert.equal(rows.length, captures.length);
  assert.deepEqual(new Set(rows.map(row => row.source)), new Set(marketplaces.map(source => source.name)));
  assert.deepEqual([offer('970001000').version, offer('970001000').subtotal, offer('970001000').shipping], ['CN', 63143, null]);
  assert.deepEqual([offer('970001004').version, offer('970001004').duty], ['RU', 7103]);
  assert.deepEqual([offer('970001002').version, offer('970001002').ram], [null, 12]);
  assert.deepEqual([offer('970001013').version, offer('970001013').promo.subtotal], ['CN', 61460]);
  assert.deepEqual([offer('970001007').price, offer('970001007').promo.subtotal], [62007, 66450]);
  assert.deepEqual([offer('970001009').shipping, offer('970001009').subtotal], [0, 80551]);
  assert.equal(offer('970001010').condition, 'Яндекс Пэй');
  assert.ok(rows.every(row => !row.belowThreshold));
});

test('does not use a price for a different selected SKU or flag an exact-threshold or incomplete offer', () => {
  const ali = captures.find(row => row.url.includes('970001011'));
  const wk = captures.find(row => row.url.includes('970001000'));
  const differentSku = { ...ali, lines: ali.lines.map((line, i) => i === 3 ? '12GB 256GB' : line) };
  const flat = { ...wk, lines: ['Казань', wk.lines[1], '50 000 ₽', 'Без пошлины', 'В корзину', 'В пункт выдачи', 'Бесплатно'] };
  assert.deepEqual(makeComparison([differentSku], city, threshold).rows, []);
  assert.equal(makeComparison([flat], city, 50000).rows[0].belowThreshold, false);
  assert.equal(makeComparison([flat], city, 50001).rows[0].belowThreshold, true);
  assert.equal(makeComparison([wk], city, 70000).rows[0].belowThreshold, false);
  assert.equal(makeComparison([flat], 'Москва', 50001).rows[0].belowThreshold, true);
  assert.deepEqual(makeComparison([{ ...flat, lines: [...flat.lines, 'Нет в наличии'] }], city, 60000).rows, []);
});

test('uses scores from the seller block and keeps the original rating scales', () => {
  const { rows } = makeComparison([
    ...captures.filter(row => row.url.includes('970001007')).map(row => ({ ...row,
      lines: [row.lines[0], row.title, '5.0 · 41 оценка', ...row.lines.slice(2),
        'Магазин', '2.3 K подписчиков', 'Oasis Supply', 'Перейти', '4.9', 'Чат', 'Заказы', '2.4 K', 'О магазине'],
    })),
    ...captures.filter(row => row.url.includes('970001000')).map(row => ({ ...row,
      sellerInfo: { name: 'Находки из Китая', score: '5,0' }, productReviews: '5 · 5 оценок',
    })),
    ...captures.filter(row => row.url.includes('970001010')).map(row => ({ ...row,
      sellerInfo: { name: 'Seller Example', score: '4.9', count: '76 оценок' }, productReviews: '5.0\n3 оценки\n1 отзыв',
    })),
    ...captures.filter(row => row.url.includes('970001013')).map(row => ({ ...row, sellerInfo: { name: 'Market Sample', score: '93,42', scale: 100 } })),
    ...captures.filter(row => row.url.includes('970001008')).map(row => ({ ...row, lines: [...row.lines, '5.0', '41 отзыв'] })),
    ...captures.filter(row => row.url.includes('970001004')).map(row => ({ ...row, sellerInfo: { name: 'Другой продавец', score: '28' } })),
  ], city, threshold);
  const table = new Map(rows.map(row => [row.seller, ratingLabel(row.sellerRating)]));
  assert.equal(rows.length, 6);
  assert.equal(table.get('Oasis Supply'), '4,9 / 5');
  assert.equal(table.get('Находки из Китая'), '5,0 / 5');
  assert.equal(table.get('Seller Example'), '4,9 / 5 · 76 оценок');
  assert.equal(table.get('Market Sample'), '93,42%');
  assert.equal(table.get(undefined), '');
  assert.equal(table.get('Другой продавец'), '');
  assert.equal(ratingLabel(rows.find(row => row.seller === 'Находки из Китая').productRating), '5,0 / 5 · 5 оценок');
  assert.equal(ratingLabel(rows.find(row => row.seller === 'Seller Example').productRating), '5,0 / 5 · 1 отзыв');
});

test('reads explicit Wildberries delivery rates without treating delivery dates as free', () => {
  const source = captures.find(row => row.url.includes('970001000'));
  const read = delivery => makeComparison([{ ...source, wbPricing: { delivery } }], city, 63144).rows[0];
  assert.equal(read('19–23 декабря,\nсклад продавца').shipping, null);
  assert.equal(read('19–23 декабря,\nсклад продавца').potentiallyBelow, true);
  assert.equal(read('19–23 декабря,\nсклад продавца').thresholdComparable, false);
  assert.equal(read('Пункт выдачи\nБесплатно при заказе от 70 000 ₽').shipping, null);
  assert.equal(read('Доставка в пункт выдачи: бесплатно').potentiallyBelow, true);
  assert.equal(read('Доставка в пункт выдачи: бесплатно').shipping, 0);
  assert.equal(read('Доставка\n149 ₽').shipping, 149);
  assert.equal(read('Доставка\n149 ₽').potentiallyBelow, false);
});

test('prioritizes exact URLs, low priced matches and both regional versions', () => {
  const wb = id => `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
  const entries = [
    { url: wb(1), title: 'Смартфон X300 Pro 12/512 china', price: 60000 },
    { url: wb(2), title: 'Смартфон X300 Pro 12/512 china', price: 53000 },
    { url: wb(3), title: 'Смартфон X300 Pro 16/512 Ростест', price: 68000 },
    { url: wb(4), title: 'Чехол для X300 Pro 16/512 Ростест', price: 200 },
    { url: wb(5), title: 'Смартфон X300 Pro Max 16/512 Ростест', price: 50000 },
  ];
  assert.deepEqual(pickCandidates(entries, [wb(9)]), [wb(9), wb(2), wb(1), wb(3)]);
  assert.equal(cardLink('https://www.wildberries.ru.evil.example/catalog/9/detail.aspx'), null);
});

test('ranks the cheapest matching WB cards and budgets for both 512 GB configurations', () => {
  const wb = marketplaces[0];
  const urls = searchLinks(wb, city).map(url => new URL(url));
  assert.equal(urls[0].searchParams.get('search'), 'vivo x300 pro');
  assert.ok(urls.slice(0, -1).every(url => url.searchParams.get('sort') === 'priceup'));
  assert.equal(urls.at(-1).searchParams.get('search'), 'vivo x300 pro mediatek dimensity 95');
  assert.equal(urls.at(-1).searchParams.has('sort'), false);
  const entries = [52020, 52022, 52032, 52033, 56800, 57700].map((price, i) => ({
    url: `https://wildberries.ru/catalog/${i + 1}/detail.aspx`,
    title: `Смартфон X300 Pro, ${i < 4 ? 16 : 12} 512ГБ`, price,
  }));
  assert.equal(pickCandidates(entries, [], 4).at(-1), cardLink(entries[4].url).url);
  assert.equal(cardLink('https://wildberries.ru/catalog/970001048/detail.aspx').url, 'https://www.wildberries.ru/catalog/970001048/detail.aspx');
});

test('uses the WB card price and counts the wallet offer below the phone-only threshold', () => {
  const title = 'Смартфон Vivo X300 Pro, 12/512ГБ';
  const base = {
    url: 'https://wildberries.ru/catalog/970001048/detail.aspx', title,
    lines: ['Казань', title, 'Китайская версия', '00:16:00до конца акции', '80 730 ₽', 'Купить сейчас', '19–23 декабря'],
  };
  const account = {
    ...base,
    wbPricing: { current: '49 932 ₽', duty: 'Пошлина +5 447 ₽', labels: 'С WB Кошельком', signedIn: true },
  };
  const publicCard = {
    ...base,
    wbPricing: { current: '53 120 ₽', duty: 'Пошлина +5 925 ₽' },
    searchPrices: [{ price: 52032, condition: 'WB Кошелёк' }],
  };
  const offer = (capture, basis) => makeComparison([capture], city, 50000, basis).rows[0];
  const loggedIn = offer(account, 'phone');
  assert.deepEqual([loggedIn.price, loggedIn.duty, loggedIn.subtotal, loggedIn.condition, loggedIn.timeLeft],
    [49932, 5447, 55379, 'WB Кошелёк', '00:16:00']);
  assert.equal(loggedIn.belowThreshold, false);
  assert.equal(loggedIn.potentiallyBelow, true);
  assert.equal(offer(account, 'total').potentiallyBelow, false);
  const anonymously = offer(publicCard, 'phone');
  assert.deepEqual([anonymously.price, anonymously.subtotal, anonymously.condition, anonymously.potentiallyBelow], [53120, 59045, null, false]);
  const onlyInSearch = offer({ ...account, wbPricing: { ...account.wbPricing, labels: '' }, searchPrices: [{ price: 49932, condition: 'WB Кошелёк + WB Клуб' }] }, 'phone');
  assert.equal(onlyInSearch.condition, 'WB Кошелёк + WB Клуб');
});

test('assumes zero missing duty for phones up to 20,000 roubles and keeps explicit duties', () => {
  const title = 'Смартфон Vivo X300 Pro, 12/512 ГБ';
  const url = 'https://www.wildberries.ru/catalog/970001048/detail.aspx';
  const read = (price, duty) => makeComparison([{
    title, url, lines: [title, 'Купить сейчас'], wbPricing: { current: `${price} ₽`, duty },
  }], city, 58000, 'total');
  for (const price of [6000, 20000]) {
    const [row] = groupOffers(read(price).rows).matches;
    assert.deepEqual([row.duty, row.approximateDuty, row.sortPrice], [0, true, price]);
    assert.equal(row.missing.includes('пошлина'), false);
  }
  const [unconfirmed] = groupOffers(read(20001).rows).others;
  assert.equal(unconfirmed.duty, null);
  const [explicit] = groupOffers(read(6000, 'Пошлина 1 200 ₽').rows).matches;
  assert.deepEqual([explicit.duty, explicit.approximateDuty, explicit.sortPrice], [1200, false, 7200]);
  const saved = read(6000);
  saved.rows[0] = { ...saved.rows[0], duty: null, approximateDuty: false, potentiallyBelow: false };
  const [restored] = groupOffers(withHistory(saved, {}, { city, product: defaultProduct }).rows).matches;
  assert.equal(restored.duty, 0);
});

test('the browser scan reads a card through its own tab and records an unavailable search', async () => {
  const source = marketplaces[0];
  const capture = captures[0];
  const urls = [];
  const closed = [];
  const found = [];
  const unavailable = searchLinks(source, city).at(-1);
  const tab = { id: 8, status: 'complete' };
  const navigate = url => { tab.url = url; urls.push(url); return tab; };
  globalThis.chrome = {
    tabs: { create: ({ url }) => navigate(url), update: (_, { url }) => navigate(url), get: () => tab, remove: async id => { closed.push(id); } },
    scripting: { executeScript: async ({ args }) => [{ result: args[0] === 'search'
      ? tab.url === unavailable ? { blocked: true } : { entries: [{ url: capture.url, title: 'Смартфон X300 Pro 12/512 china', price: 56683 }] }
      : capture }] },
  };
  try {
    const scan = await scanMarket(source, city, [capture.url], () => {}, defaultProduct, undefined, card => found.push(card.url));
    assert.equal(urls.length, 6);
    assert.deepEqual(closed, [tab.id]);
    assert.equal(scan.attempted, 1);
    assert.equal(scan.blocked, 1);
    assert.deepEqual(scan.issues, [{ stage: 'Поиск по магазину', url: unavailable }]);
    assert.deepEqual(found, [capture.url]);
    assert.equal(makeComparison(scan.captures, city, threshold).rows[0].subtotal, 63143);
  } finally {
    delete globalThis.chrome;
  }
});

test('finds a WB offer omitted by price sorting and verifies memory and wallet price on its card', async () => {
  const source = marketplaces[0];
  const title = 'Оригинальный смартфон vivo X300 Pro 5G Mediatek Dimensity 95';
  const url = 'https://www.wildberries.ru/catalog/970001002/detail.aspx';
  const capture = { title, url,
    lines: [title, '4,9 · 12 оценок', 'Свойство 2', 'Доставка: Материковый Китай', 'Свойство 3', 'Комплект: 12GB 512GB',
      'Модель', 'X300 Pro', '51 362 ₽', '83 042 ₽', 'Пошлина +5 699 ₽', 'Купить сейчас', 'В корзине', '20–24 декабря,', 'склад продавца'],
    wbPricing: { current: '51 362 ₽', duty: 'Пошлина +5 699 ₽', labels: 'С WB Кошельком' },
  };
  const tab = { id: 21, status: 'complete' };
  const checked = [];
  const navigate = href => { tab.url = href; return tab; };
  globalThis.chrome = {
    tabs: { create: ({ url }) => navigate(url), update: (_, { url }) => navigate(url), get: () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      if (mode === 'open-description') return [{ result: false }];
      if (mode === 'card') return [{ result: capture }];
      const { searchParams } = new URL(tab.url);
      const expanded = searchParams.get('search') === 'vivo x300 pro mediatek dimensity 95' && !searchParams.has('sort');
      const cheaperDifferentStorage = { title: 'Смартфон vivo X300 Pro 12/256 ГБ',
        url: 'https://www.wildberries.ru/catalog/970001049/detail.aspx', price: 49500 };
      return [{ result: { entries: expanded ? [{ title, url, price: 54641 }] : [cheaperDifferentStorage] } }];
    } },
  };
  try {
    const scan = await scanMarket(source, city, [], () => {}, defaultProduct, undefined, card => checked.push(card.url));
    assert.deepEqual(checked, [url]);
    const { matches } = groupOffers(makeComparison(scan.captures, city, 59000).rows);
    assert.deepEqual(matches.map(row => [row.ram, row.storage, row.best.price, row.duty, row.sortPrice, row.shipping, row.condition]),
      [[12, 512, 51362, 5699, 57061, null, 'WB Кошелёк']]);
  } finally { delete globalThis.chrome; }
});

test('finds Pixel 10 Pro 512 GB through the exact Ozon filters when text search returns other variants', async () => {
  const ozon = marketplaces.find(source => source.id === 'ozon');
  const product = { brand: 'Google', model: 'Pixel 10 Pro', storage: 512, version: 'any' };
  const title = 'Google Смартфон Google Pixel 10 Pro — разблокированный, USA 16/512 ГБ, Nano-SIM, eSIM, голубой';
  const url = 'https://www.ozon.ru/product/google-pixel-10-pro-970001050/';
  const tab = { id: 76, status: 'complete' };
  const searched = [];
  const goto = value => {
    const request = new URL(value);
    if (request.pathname === '/search/') {
      searched.push(request);
      request.pathname = '/category/smartfony-15502/google-970001051/';
    }
    tab.url = request.href;
    return tab;
  };
  globalThis.chrome = {
    tabs: { create: async ({ url }) => goto(url), update: async (_, { url }) => goto(url), get: async () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      if (mode === 'search') {
        const { searchParams } = new URL(tab.url);
        const filtered = searchParams.get('exactmodels') === '101871530' && searchParams.get('volumememoryphone') === '100956392';
        return [{ result: { entries: filtered ? [
          { title, url: `${url}?at=tracking`, price: 79762 },
          { title: 'Восстановленный Google Pixel 10 Pro JP 16/512 ГБ', url: 'https://www.ozon.ru/product/970001052/', price: 85862 },
        ] : [{ title: 'Google Смартфон Pixel 10 Pro Global 16/128 ГБ', url: 'https://www.ozon.ru/product/970001053/', price: 63468 }] } }];
      }
      assert.equal(mode, 'card');
      assert.equal(tab.url, url);
      return [{ result: { title, url, lines: [city, title, 'Встроенная память:', '512 ГБ', '256 ГБ', '128 ГБ',
        '79 762 ₽', 'С банками', '83 512 ₽', '92 709 ₽', 'С другими банками', '~10 522 ₽ доплата за таможенный платёж',
        'В корзину', 'Доставка и возврат', 'Пункты выдачи Ozon', 'С 14 декабря', 'Входит в заказ'] } }];
    } },
  };
  try {
    const result = await scanMarket(ozon, city, [], () => {}, product);
    assert.equal(result.error, undefined);
    assert.equal(result.attempted, 1);
    assert.equal(searched[0].searchParams.get('exactmodels'), '101871530');
    assert.equal(searched[0].searchParams.get('volumememoryphone'), '100956392');
    assert.ok(searched.slice(1).every(request => !request.searchParams.has('exactmodels')));
    const { rows } = makeComparison(result.captures, city, 100000, 'total', product);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, url);
    assert.equal(rows[0].duty, 10522);
    assert.equal(rows[0].shipping, 0);
    assert.equal(rows[0].best.subtotal, 90284);
    assert.equal(groupOffers(rows).matches.length, 1);
  } finally { delete globalThis.chrome; }
});

test('recalculates the main Ozon card duty estimate for the seller-list price', () => {
  const url = 'https://www.ozon.ru/product/vivo-x300-pro-970001029/';
  const title = 'vivo Смартфон X300 Pro Ростест (EAC) 16/512 ГБ, eSIM, чёрный';
  const price = ['72 173 ₽', 'С банками', '75 314 ₽', '228 377 ₽', 'С другими банками'];
  const card = { title, url, lines: [title, ...price, 'В корзину'], ozonSellerFloor: 61243 };
  const read = capture => makeComparison([capture], city, 83000).rows;
  const [unread, checked] = read({ ...card, ozonDetails: { duty: '~9 292 ₽\nдоплата за таможенный платёж' } });
  assert.equal(checked.url, unread.url);
  assert.equal(unread.fromSellerList, true);
  assert.deepEqual([unread.duty, unread.approximateDuty, unread.best.subtotal], [7181, true, 68424]);
  assert.deepEqual(groupOffers([unread, checked]).matches, [unread, checked]);
  assert.deepEqual([checked.best.price, checked.duty, checked.approximateDuty, checked.best.subtotal], [72173, 9292, true, 81465]);

  const fromLines = duty => read({ ...card, ozonSellerFloor: undefined, lines: [title, ...duty, ...price, 'В корзину'] })[0];
  const splitCaptionFirst = fromLines(['Пошлина:', '9 292 ₽']);
  const splitAmountFirst = fromLines(['~9 292 ₽', 'доплата за таможенный платёж']);
  assert.deepEqual([splitCaptionFirst.best.price, splitCaptionFirst.duty, splitCaptionFirst.best.subtotal], [72173, 9292, 81465]);
  assert.deepEqual([splitAmountFirst.best.price, splitAmountFirst.duty, splitAmountFirst.approximateDuty], [72173, 9292, true]);
  assert.equal(fromLines(['Пошлина не требуется']).duty, 0);
  assert.equal(fromLines(['О таможенной пошлине']).duty, null);
  assert.equal(fromLines([]).potentiallyBelow, false);
});

test('shows Ozon location when known and compares the same price for street-only and out-of-town pickup', () => {
  const product = { brand: 'Google', model: 'Pixel 10 Pro', storage: 512, version: 'any' };
  const url = 'https://www.ozon.ru/product/google-pixel-10-pro-970001050/';
  const title = 'Google Смартфон Pixel 10 Pro USA 16/512 ГБ, голубой';
  const prefix = ['Каталог', 'Укажите адрес', ...Array(36).fill('Обзор')];
  const details = destination => [title, '79 762 ₽', 'С банками', '83 512 ₽', '92 709 ₽', 'С другими банками',
    '~10 522 ₽ доплата за таможенный платёж', 'В корзину', 'Доставка и возврат', destination,
    'Пункты выдачи Ozon', 'С 14 декабря', 'Входит в заказ'];
  const data = { title, url, lines: [...prefix, ...details('Казань, Республика Татарстан')] };
  const check = (capture, selected = product) => makeComparison([capture], 'Казань', 100000, 'total', selected).rows;
  const [fallback] = check(data);
  assert.equal(fallback.region, true);
  assert.equal(fallback.deliveryCity, 'Казань');
  assert.equal(fallback.version, 'USA');
  assert.equal(groupOffers([fallback]).matches.length, 1);

  const [row] = check({ ...data, ozonDetails: { destination: 'Казань, Республика Татарстан', version: 'USA' } });
  assert.equal(row.version, 'USA');
  assert.equal(row.best.subtotal, 90284);
  assert.equal(row.approximateDuty, true);
  assert.equal(row.thresholdComparable, true);
  assert.deepEqual(groupOffers([row]).matches, [row]);
  assert.deepEqual(check({ ...data, ozonDetails: { version: 'USA' } }, { ...product, version: 'RU' }), []);
  assert.deepEqual(check({ ...data, ozonDetails: { refurbished: true } }), []);

  const [differentCity] = check({ ...data, lines: ['Казань', ...prefix, ...details('Москва, ул. Примерная, 1')] });
  assert.equal(differentCity.region, false);
  assert.equal(differentCity.deliveryCity, 'Москва');
  assert.deepEqual(groupOffers([differentCity]).matches, [differentCity]);
  const [streetOnly] = check({ ...data, lines: [...prefix, ...details('Вокзальная ул., 7')] });
  assert.equal(streetOnly.region, false);
  assert.equal(streetOnly.deliveryCity, undefined);
  assert.equal(streetOnly.pickupCityUnknown, true);
  assert.equal(streetOnly.best.subtotal, 90284);
  assert.deepEqual(groupOffers([streetOnly]).matches, [streetOnly]);

  const output = { checkedAt: 123, threshold: 100000, basis: 'total', rows: [streetOnly] };
  const { output: recorded, data: history } = recordPrices({}, 'pixel-watch', output);
  assert.equal(recorded.rows[0].history[0].total, 90284);
  assert.ok(history['pixel-watch']);
  const legacy = { ...output, rows: [{ ...streetOnly, thresholdComparable: false, potentiallyBelow: false }], coverage: [{ source: 'Ozon', deals: 0 }] };
  const loaded = withHistory(legacy, {}, { product, city });
  assert.equal(groupOffers(loaded.rows).matches.length, 1);
  assert.equal(loaded.coverage[0].deals, 1);
});

test('compares the three cheapest unique Ozon panel offers without visiting additional cards or shops', async () => {
  const product = { brand: 'Apple', model: 'iPhone 18 Pro', storage: 512, version: 'any' };
  const url = id => `https://www.ozon.ru/product/${id}/`;
  const mainUrl = url('970001054');
  const cheaperUrl = url('970001055');
  const sellerUrl = 'https://www.ozon.ru/seller/970001056/';
  const mainTitle = 'Apple Смартфон iPhone 18 Pro USA 12/512 ГБ, eSIM, голубой';
  const tab = { id: 75, status: 'complete' };
  const visited = [];
  const streamed = [];
  let sellerClicks = 0;
  const goto = href => { visited.push(href); tab.url = href; return tab; };
  const main = { title: mainTitle, url: mainUrl, ozonSellerFloor: 130428, lines: [city, mainTitle, '136 440 ₽', 'С банками',
    '145 427 ₽', '178 375 ₽', 'С другими банками', '~19 772 ₽ доплата за таможенный платёж', 'В корзину',
    'Пункты выдачи Ozon', 'С 13 декабря', 'Входит в заказ'] };
  globalThis.chrome = {
    tabs: { create: async ({ url }) => goto(url), update: async (_, { url }) => goto(url), get: async () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      switch (mode) {
        case 'search': return [{ result: { entries: [{ title: mainTitle, url: mainUrl }] } }];
        case 'card': return [{ result: main }];
        case 'open-ozon-sellers':
          assert.equal(tab.url, mainUrl);
          sellerClicks += 1;
          return [{ result: true }];
        case 'ozon-sellers': return [{ result: { sellers: [
          { sellerUrl: 'https://example.com/seller/1/', price: 99000 },
          { offerUrl: mainUrl, price: 100000 },
          { offerUrl: cheaperUrl, price: 130428, sellerName: 'Другой продавец', duty: '17 500 ₽' },
          { sellerUrl, sellerName: 'Apple Shop', price: 131000 },
          { sellerUrl: `${sellerUrl}?ref=duplicate`, sellerName: 'Apple Shop', price: 130700 },
          { offerUrl: url('970001057'), price: 131100, customsText: 'Пошлина не требуется' },
          { offerUrl: url('970001058'), price: 131200 },
        ] } }];
        default: throw new Error(`Unexpected inspection mode ${mode}`);
      }
    } },
  };
  try {
    const disabled = new Set(['wb', 'market', 'ali', 'shop.example']);
    const shops = [shopSettings({ site: 'shop.example' })];
    const scans = await scanPrices(city, product, () => {}, undefined, card => streamed.push(card.url), shops,
      ['https://www.wildberries.ru/catalog/999/detail.aspx'], disabled);
    assert.deepEqual(scans.map(scan => scan.source), ['Ozon']);
    const [scan] = scans;
    assert.equal(scan.error, undefined);
    assert.equal(scan.attempted, 1);
    assert.deepEqual(streamed, [mainUrl]);
    assert.deepEqual(visited.filter(href => /\/(?:seller|product)\//.test(href)), [mainUrl]);
    const { rows } = makeComparison(scan.captures, city, 131000, 'phone', product);
    assert.deepEqual(rows.map(row => [row.url, row.best.price, row.seller]), [
      [cheaperUrl, 130428, 'Другой продавец'], [mainUrl, 130700, 'Apple Shop'],
      [url('970001057'), 131100, undefined], [mainUrl, 136440, undefined],
    ]);
    assert.deepEqual(groupOffers(rows).matches.map(row => row.best.price), [130428, 130700]);
    assert.equal(new Set(rows.map(offerRowKey)).size, rows.length);
    const total = makeComparison(scan.captures, city, 150000, 'total', product);
    assert.deepEqual(groupOffers(total.rows).matches.map(row => row.best.subtotal), [131100, 147928, 148263]);
    assert.deepEqual(total.rows.filter(row => row.fromSellerList).map(row => [row.duty, row.approximateDuty, row.shipping]),
      [[0, false, null], [17500, false, null], [17563, true, null]]);
    const settings = { city, product, basis: 'phone', threshold: 131000 };
    const saved = { ...makeComparison(scan.captures, city, 131000, 'phone', product), checkedAt: 10 };
    const { data } = recordPrices({}, productKey(settings), saved);
    assert.deepEqual(withHistory(saved, data, settings).rows.map(row => row.history.at(-1).phone), [130428, 130700, 131100, 136440]);
    for (const floor of [undefined, 136440, 140000]) {
      main.ozonSellerFloor = floor;
      const skipped = await scanMarket(marketplaces[1], city, [], () => {}, product);
      assert.deepEqual(skipped.issues, []);
      assert.deepEqual(skipped.captures.map(card => card.ozonSellerOffers), [[]]);
    }
    assert.equal(sellerClicks, 1);
  } finally {
    delete globalThis.chrome;
  }
});

test('distinguishes model suffixes and storage on regular retailer cards', () => {
  const product = (brand, model, storage = 256, version = 'any') => ({ brand, model, storage, version });
  assert.equal(matchesProduct('Смартфон VIVO X300s 256ГБ', product('vivo', 'X300')), false);
  assert.equal(matchesProduct('VIVO X500 Pro Max CN 512GB', product('vivo', 'X500 Pro')), false);
  assert.equal(matchesProduct('VIVO X500ProMax CN 512GB', product('vivo', 'X500 Pro Max')), true);
  assert.equal(matchesProduct('Samsung Galaxy S26+ 256GB', product('Samsung', 'Galaxy S26')), false);
  assert.equal(matchesProduct('Apple iPhone 18 Pro Max 1 ТБ', product('Apple', 'iPhone 18 Pro Max', 1024)), true);
  assert.equal(matchesProduct('Смартфон Redmi Note 15 Pro+ 256 ГБ', product('Redmi', 'Note 15 Pro')), false);
  assert.equal(matchesProduct('OnePlus 15R 256GB', product('Xiaomi', '15')), false);
  assert.equal(matchesProduct('Google Pixel 11 Pro XL 256GB', product('Google', 'Pixel 11 Pro')), false);

  const title = 'Смартфон Apple iPhone 17 256 ГБ Global';
  const url = 'https://www.wildberries.ru/catalog/999/detail.aspx';
  const data = [{ url, title, lines: ['Казань', title, '65 000 ₽', 'Купить сейчас'] }];
  const output = request => makeComparison(data, city, 66000, 'phone', request).rows;
  const [available] = output(product('Apple', 'iPhone 17'));
  assert.deepEqual([available.storage, available.ram, available.version, available.potentiallyBelow], [256, null, 'Global', true]);
  assert.deepEqual(output(product('Apple', 'iPhone 17', 512)), []);
  assert.deepEqual(output(product('Apple', 'iPhone 17', 256, 'CN')), []);
  assert.deepEqual(output(product('Apple', 'iPhone 17 Pro')), []);
  assert.match(new URL(searchLinks(marketplaces[1], city, product('Apple', 'iPhone 17'))[1]).searchParams.get('text'), /Apple iPhone 17 256/);
});

test('requires a branded numeric model and removes RAM matches from new and saved comparisons', () => {
  const product = { brand: 'OnePlus', model: '16', storage: 512, version: 'any' };
  const wrongTitles = [
    'OnePlus Смартфон 13s IND 16/512 ГБ, Nano-SIM, eSIM, черный',
    'Смартфон OnePlus OnePlus_13s 512 ГБ 16 ГБ Черный',
    'Смартфон OnePlus 15 16/512 ГБ OxygenOS 16',
    'OnePlus Смартфон Nord 6 16 ГБ/512 ГБ',
    'OnePlus 16/512 ГБ',
    'OnePlus 16 ГБ 512 ГБ',
    'OnePlus 16R 512 ГБ',
    'OnePlus 16 R 512 ГБ',
  ];
  const trueTitle = 'OnePlus Смартфон Oneplus 16 5G NFC Snapdragon 8 Elite Extreme Gen 6 CN 16/512 ГБ, черный';
  for (const title of wrongTitles) assert.equal(matchesProduct(title, product), false, title);
  for (const title of [trueTitle, 'OnePlus Смартфон 16 512 ГБ', 'Смартфон OnePlus OnePlus_16 512 ГБ']) {
    assert.equal(matchesProduct(title, product), true, title);
  }
  const wrong = 'https://www.ozon.ru/product/oneplus-smartfon-13s-ind-16-512-gb-nano-sim-esim-chernyy-970001059/';
  const right = 'https://www.ozon.ru/product/970001025/';
  const entries = [{ url: wrong, title: wrongTitles[0], price: 45000 }, { url: right, title: trueTitle, price: 90000 }];
  assert.deepEqual(pickCandidates(entries, [], 10, product), [right]);
  const output = makeComparison(entries.map(row => ({ ...row, lines: [city, row.title, `${row.price} ₽`, 'В корзину'] })), city, 100000, 'phone', product);
  assert.deepEqual(output.rows.map(row => row.url), [right]);
  const stale = { ...output.rows[0], title: wrongTitles[0], url: wrong };
  const hydrated = withHistory({ ...output, rows: [stale, ...output.rows] }, {}, { product, city });
  assert.deepEqual(hydrated.rows.map(row => row.url), [right]);
});

test('reads the cheaper 12/512 Ozon SKU linked from the 16/512 memory selector', async () => {
  const product = { brand: 'vivo', model: 'X300 Pro', storage: 512, version: 'any' };
  const mainUrl = 'https://www.ozon.ru/product/970001029/';
  const alternate = 'https://www.ozon.ru/product/970001030/';
  const title = 'Смартфон vivo X300 Pro';
  const cards = new Map([
    [mainUrl, {
      title, url: mainUrl, lines: [title, '61 679 ₽', 'Пошлина 7 000 ₽', 'В корзину'],
      ozonDetails: { ram: '16', storage: '512 ГБ' },
      ozonVariants: [
        { url: `${alternate}?from_sku=970001029`, label: '12 ГБ', ramOption: true },
        { url: alternate, label: '12 / 512 ГБ', ramOption: false },
        { url: 'https://www.ozon.ru/product/9997/', label: '12/256 ГБ', ramOption: true },
        { url: 'https://www.ozon.ru/product/9998/', label: 'Чёрный', ramOption: false },
      ],
    }],
    [alternate, {
      title, url: alternate, lines: [title, '60 000 ₽', 'Пошлина 6 000 ₽', 'В корзину'],
      ozonDetails: { ram: '12 ГБ', storage: '512' },
    }],
  ]);
  const tab = { id: 76, status: 'complete' };
  const visited = [];
  const goto = url => { tab.url = url; visited.push(url); return tab; };
  globalThis.chrome = {
    tabs: { create: async ({ url, active }) => { assert.equal(active, false); return goto(url); },
      update: async (_, { url }) => goto(url), get: async () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => [{ result: mode === 'search'
      ? { entries: [{ title: `${title} 16/512 ГБ`, url: mainUrl }] } : cards.get(tab.url) }] },
  };
  try {
    const scan = await scanMarket(marketplaces[1], city, [], () => {}, product);
    assert.deepEqual(scan.issues, []);
    assert.deepEqual(visited.filter(url => url.includes('/product/')), [mainUrl, alternate]);
    const { rows } = makeComparison(scan.captures, city, 70000, 'total', product);
    assert.deepEqual(rows.map(row => [row.ram, row.storage, row.price, row.duty, row.url]), [
      [12, 512, 60000, 6000, alternate], [16, 512, 61679, 7000, mainUrl],
    ]);
  } finally { delete globalThis.chrome; }
});

test('recovers from a lost background click and keeps legacy Ozon list price history readable', async () => {
  const product = { brand: 'OnePlus', model: '16', storage: 512, version: 'CN' };
  const mainUrl = 'https://www.ozon.ru/product/970001060/';
  const sellerUrl = 'https://www.ozon.ru/seller/970001061/';
  const title = 'OnePlus Смартфон Oneplus 16 CN 16/512 ГБ, Nano-SIM, черный';
  const main = { title, url: mainUrl, ozonSellerFloor: 80632, lines: [title, '85 382 ₽', 'С банками', '89 763 ₽', 'С другими банками',
    '~11 459 ₽ доплата за таможенный платёж', 'В корзину'] };
  const tab = { id: 76, status: 'complete' };
  const streamed = [];
  let sellerClicks = 0;
  const goto = url => {
    tab.url = url;
    tab.status = 'complete';
    return tab;
  };
  globalThis.chrome = {
    tabs: { create: async ({ url }) => goto(url), update: async (_, { url }) => goto(url), get: async () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args: [mode] }) => {
      switch (mode) {
        case 'search': return [{ result: { entries: [{ title, url: mainUrl }] } }];
        case 'card': return [{ result: main }];
        case 'open-ozon-sellers':
          sellerClicks += 1;
          tab.status = 'loading';
          return [{ result: true }];
        case 'ozon-sellers': return [{ result: sellerClicks === 1 ? { sellers: [], panelOpen: false }
          : { sellers: [{ sellerUrl, price: 80632 }], panelOpen: true } }];
        default: throw new Error(`Unexpected inspection mode ${mode}`);
      }
    } },
  };
  try {
    const scan = await scanMarket(marketplaces[1], city, [], () => {}, product, undefined, card => streamed.push(card.url));
    assert.equal(sellerClicks, 2);
    assert.deepEqual(scan.issues, []);
    assert.deepEqual(streamed, [mainUrl]);
    const unresolved = makeComparison(scan.captures, city, 80000, 'total', product);
    const { matches, others } = groupOffers(unresolved.rows);
    assert.deepEqual(matches, []);
    assert.equal(others.length, 2);
    assert.equal(others[0].fromSellerList, true);
    assert.equal(others[0].url, mainUrl);
    assert.equal(others[0].best.price, 80632);
    assert.equal(others[0].duty, 10089);
    assert.equal(others[0].shipping, null);
    const phone = makeComparison([scan.captures[0]], city, 81000, 'phone', product);
    assert.deepEqual(groupOffers(phone.rows).matches.map(row => row.best.price), [80632]);
    const total = makeComparison([scan.captures[0]], city, 95000, 'total', product);
    assert.deepEqual(groupOffers(total.rows).matches.map(row => row.sortPrice), [90721]);

    const noSellerLink = makeComparison([{ ...main, ozonSellerFloor: 80632 }], city, 80000, 'total', product);
    assert.equal(noSellerLink.rows[0].url, noSellerLink.rows[1].url);
    assert.notEqual(offerRowKey(noSellerLink.rows[0]), offerRowKey(noSellerLink.rows[1]));
    const saved = { ...noSellerLink, checkedAt: 10 };
    const settings = { city, product };
    const { data } = recordPrices({}, productKey(settings), saved);
    const restored = withHistory({ ...saved, rows: [saved.rows[1]] }, data, settings);
    assert.deepEqual(restored.rows.map(row => row.history.at(-1).phone), [80632, 85382]);

  } finally { delete globalThis.chrome; }
});

test('reopens the same Ozon card once when its seller panel times out and collects the recovered seller', async () => {
  const product = { brand: 'vivo', model: 'X300 Pro', storage: 512, version: 'any' };
  const url = 'https://www.ozon.ru/product/970001029/';
  const alternate = 'https://www.ozon.ru/product/970001030/';
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ, Китайская версия';
  const tab = { id: 76, status: 'complete' };
  const states = [];
  const updates = [];
  let createdWindows = 0;
  let visits = 0;
  const goto = current => {
    if (current === url) visits += 1;
    tab.url = current;
    return tab;
  };
  globalThis.chrome = {
    tabs: {
      create: async ({ url, active }) => { assert.equal(active, false); return goto(url); },
      update: async (_, options) => { updates.push(options); return goto(options.url); },
      get: async () => tab, remove: async () => {},
    },
    windows: { create: async () => { createdWindows += 1; return { id: 94 }; } },
    scripting: { executeScript: async ({ args: [mode] }) => {
      switch (mode) {
        case 'search': return [{ result: { entries: [{ title, url }] } }];
        case 'card': return [{ result: { title, url: tab.url, lines: [title, tab.url === url ? '72 173 ₽' : '61 243 ₽',
          'Пошлина 9 292 ₽', 'В корзину'], ozonSellerFloor: tab.url === url ? 61243 : undefined } }];
        case 'open-ozon-sellers': return [{ result: true }];
        case 'ozon-sellers': return [{ result: { panelOpen: true, sellers: visits === 1 ? [] : [{ offerUrl: alternate, price: 61243 }] } }];
        default: throw new Error(`Unexpected inspection mode ${mode}`);
      }
    } },
  };
  try {
    const scan = await scanMarket(marketplaces[1], city, [], (_, status) => states.push(status), product);
    assert.equal(visits, 2);
    assert.equal(createdWindows, 0);
    assert.ok(updates.every(options => !options.active));
    assert.ok(states.includes('повторно открываю список других продавцов'));
    assert.deepEqual(scan.issues, []);
    assert.deepEqual(scan.captures.map(card => card.url), [url]);
    const { rows } = makeComparison(scan.captures, city, 70000, 'phone', product);
    assert.deepEqual(rows.map(row => [row.url, row.best.price]), [[alternate, 61243], [url, 72173]]);
  } finally { delete globalThis.chrome; }
});

test('monitor restores its interval and opens a list of every match, even for one offer', async () => {
  const settings = { product: defaultProduct, city, threshold: 50000, basis: 'phone', interval: 10 };
  const url = 'https://www.ozon.ru/product/42/';
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ CN';
  let promo = '49 900 ₽';
  let includeAnother = false;
  const collect = async fields => {
    const data = [{ url, title, lines: ['Казань', title, promo, 'С банками', '54 000 ₽', 'С другими банками', 'Пошлина 5 400 ₽', 'В корзину'] }];
    if (includeAnother) data.push({ ...data[0], url: 'https://www.ozon.ru/product/43/', lines: ['Казань', title, '49 950 ₽', 'В корзину'] });
    return { ...makeComparison(data, fields.city, fields.threshold, fields.basis, fields.product), checkedAt: 123, coverage: [{ attempted: 1, blocked: 0 }] };
  };
  const alarms = new Map();
  const notifications = [];
  const tabs = [];
  let stored = [];
  const history = {};
  const api = {
    alarms: { get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value), clear: async name => alarms.delete(name) },
    storage: { local: { get: async key => ({ [key]: structuredClone(key === watchKey ? stored : history[key]) }), set: async items => {
      if (watchKey in items) stored = structuredClone(items[watchKey]);
      else Object.assign(history, structuredClone(items));
    } } },
    notifications: { getPermissionLevel: async () => 'granted', create: async (id, info) => notifications.push({ id, ...info }), clear: async () => {} },
    tabs: { create: async tab => tabs.push(tab) },
    runtime: { getURL: path => `chrome-extension://saleson/${path}` },
  };
  const monitor = createMonitor(api, collect);
  const watch = await monitor.save(settings);
  const key = alarmPrefix + watch.id;
  await monitor.runWatch(watch.id);
  assert.equal(alarms.get(key).periodInMinutes, 10);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /С банками Ozon/);
  assert.match(notifications[0].title, /найдено 1/);
  assert.match(notifications[0].message, /49\s900/);
  await monitor.openOffer(alertPrefix + watch.id);
  assert.deepEqual(tabs, [{ url: `chrome-extension://saleson/index.html?watch=${watch.id}` }]);
  assert.equal(stored[0].lastAlert.results.rows.length, 1);

  alarms.clear();
  const restarted = createMonitor(api, collect);
  await restarted.restore();
  assert.equal(alarms.get(key).periodInMinutes, 10);
  await restarted.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  promo = '50 000 ₽';
  await restarted.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  promo = '49 900 ₽';
  includeAnother = true;
  await restarted.runWatch(watch.id);
  assert.equal(notifications.length, 2);
  assert.match(notifications[1].title, /найдено 2/);
  assert.deepEqual(stored[0].lastAlert.results.rows.map(row => row.sortPrice), [49900, 49950]);

  await restarted.change(watch.id, 'toggle');
  assert.equal(alarms.has(key), false);
  await restarted.runWatch(watch.id);
  assert.equal(notifications.length, 2);
  await restarted.change(watch.id, 'toggle');
  assert.equal(alarms.get(key).periodInMinutes, 10);
  const edited = await restarted.save({ ...settings, interval: 30, threshold: 49000 }, watch.id);
  await restarted.runWatch(watch.id);
  assert.equal(edited.id, watch.id);
  assert.equal(alarms.get(key).periodInMinutes, 30);
  assert.equal(notifications.length, 2);
  await restarted.change(watch.id, 'delete');
  assert.equal(alarms.has(key), false);
  assert.deepEqual(await restarted.getWatches(), []);
});

function memoryArea() {
  const items = {};
  return {
    get: async key => ({ [key]: structuredClone(items[key]) }),
    set: async next => Object.assign(items, structuredClone(next)),
    remove: async key => { delete items[key]; },
  };
}

test('excludes the Market camera kit from search, old results and Telegram, while keeping phone bundles', async () => {
  const product = { ...defaultProduct, model: 'X300 Ultra' };
  const accessoryUrl = 'https://market.yandex.ru/card/nabor-dlya-fotografirovaniya-k-smartfonu-x300ultra-16512-gb-seryy/970001062?do-waremd5=URFGqf3tnIVaRj8nFa-Ppw';
  const phoneUrl = 'https://market.yandex.ru/card/970001063';
  const accessory = 'Набор (400 mm + держатель) для фотографирования к смартфону x300Ultra 16/512 ГБ, серый';
  const bundle = 'Смартфон vivo X300 Ultra CN 16/512 ГБ + фотонабор';
  const offers = [
    { title: accessory, url: accessoryUrl, price: 33733 },
    { title: 'vivo X300 Ultra 16/512 Photography Kit', url: 'https://market.yandex.ru/card/970001064', price: 34000 },
    { title: 'vivo X300 Ultra 16/512 + фотонабор без телефона', url: 'https://market.yandex.ru/card/970001065', price: 35000 },
    { title: bundle, url: phoneUrl, price: 68000 },
  ];
  assert.deepEqual(pickCandidates(offers, [], 10, product), [phoneUrl]);
  const data = offers.map(offer => ({ ...offer, lines: [offer.title, `${offer.price} ₽`, 'Пэй', 'Без пошлины', 'В корзину'] }));
  const settings = { product, city, threshold: 75000, basis: 'total' };
  const collect = async fields => ({ ...makeComparison(data, fields.city, fields.threshold, fields.basis, fields.product),
    checkedAt: 123, coverage: [{ source: 'Яндекс Маркет', blocked: 0 }] });
  const result = await collect(settings);
  assert.deepEqual(result.rows.map(row => row.url), [phoneUrl]);
  const stale = { ...result.rows[0], title: accessory, url: accessoryUrl };
  assert.deepEqual(withHistory({ ...result, rows: [stale, ...result.rows] }, {}, settings).rows.map(row => row.url), [phoneUrl]);
  const messages = [];
  const api = {
    storage: { local: memoryArea() }, alarms: { get: async () => undefined, create: async () => {} },
    notifications: { getPermissionLevel: async () => 'granted', create: async () => {} },
  };
  const telegram = { state: async () => ({ id: 'camera-test', enabled: true }), send: async (_, fields, rows) => messages.push(rows.map(row => row.url)) };
  const monitor = createMonitor(api, collect, telegram);
  await monitor.runWatch((await monitor.save(settings)).id);
  assert.deepEqual(messages, [[phoneUrl]]);
});

test('filters smartphone results and notifications by the minimum price of the phone', async () => {
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ';
  const wb = id => `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
  const ozon = id => `https://www.ozon.ru/product/${id}/`;
  const settings = { city, product: defaultProduct, minimumPrice: '30000', threshold: 55000, basis: 'total' };
  const cards = [
    { title, url: wb(701), lines: [title, '6 000 ₽', 'В корзину'] },
    { title, url: wb(702), lines: [title, '29 999 ₽', 'Пошлина 9 000 ₽', 'В корзину'] },
    { title, url: wb(703), lines: [title, '30 000 ₽', 'Без пошлины', 'В корзину'] },
    { title, url: ozon(704), lines: [title, '56 000 ₽', 'Без пошлины', 'В корзину'], ozonSellerOffers:
      [7000, 8000, 9000, 31000].map((price, i) => ({ price, offerUrl: ozon(705 + i), customsText: 'Без пошлины' })) },
  ];
  assert.equal(settingsOf({ ...settings, minimumPrice: '' }).minimumPrice, 0);
  assert.throws(() => settingsOf({ ...settings, minimumPrice: -1 }), /Минимальная цена/);
  assert.deepEqual(pickCandidates([
    { title, url: wb(701), price: 6000 }, { title, url: wb(703), price: 30000 },
  ], [], 1, defaultProduct, 30000), [wb(703)]);

  const collect = async fields => ({
    ...makeComparison(cards, city, fields.threshold, fields.basis, fields.product, fields.minimumPrice),
    checkedAt: Date.now(), coverage: [],
  });
  const messages = [];
  const notifications = [];
  const api = {
    storage: { local: memoryArea() }, alarms: { get: async () => undefined, create: async () => {} },
    notifications: { getPermissionLevel: async () => 'granted', create: async (...args) => notifications.push(args) },
  };
  const telegram = { state: async () => ({ id: 'floor', enabled: true }), send: async (_, fields, rows) => messages.push(rows) };
  const monitor = createMonitor(api, collect, telegram);
  const manual = await monitor.manual(settings);
  assert.deepEqual(manual.rows.map(row => row.best.price), [30000, 31000, 56000]);
  assert.deepEqual(withHistory(manual, {}, settings).rows.map(row => row.best.price), [30000, 31000, 56000]);
  const watch = await monitor.save(settings);
  await monitor.runWatch(watch.id);
  assert.equal((await monitor.getWatches())[0].settings.minimumPrice, 30000);
  assert.equal(notifications.length, 1);
  assert.deepEqual(messages.map(rows => rows.map(row => row.best.price)), [[30000, 31000]]);
});

test('alerts on recalculated Ozon totals and prefers the seller’s own customs amount when available', async () => {
  const product = { brand: 'Apple', model: 'iPhone 18 Pro', storage: 512, version: 'any' };
  const settings = { product, city, threshold: 156000, basis: 'total' };
  const title = 'Apple iPhone 18 Pro USA 12/512 ГБ';
  const prices = [127179, 128712];
  const local = memoryArea();
  const notifications = [];
  const messages = [];
  let sellerDuty;
  const api = {
    storage: { local }, alarms: { get: async () => undefined, create: async () => {} },
    notifications: { getPermissionLevel: async () => 'granted', create: async (...args) => notifications.push(args) },
  };
  const collect = async fields => {
    const captures = prices.map((price, index) => ({
      title, url: `https://www.ozon.ru/product/${970001066 + index}/`, lines: [title, '138 000 ₽', 'В корзину'],
      ozonDetails: { duty: '≈20 895 ₽' }, ozonSellerFloor: price,
      ozonSellerOffers: [{ price, duty: sellerDuty?.[index] }],
    }));
    return { ...makeComparison(captures, city, fields.threshold, fields.basis, product), checkedAt: Date.now(),
      coverage: [{ source: 'Ozon', blocked: 0 }] };
  };
  const telegram = { state: async () => ({ id: 'ozon-duty', enabled: true }), send: async (_, fields, rows) => messages.push(rows) };
  const monitor = createMonitor(api, collect, telegram);
  const watch = await monitor.save(settings);
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  assert.deepEqual(messages.map(rows => rows.map(row => row.sortPrice)), [[146451, 148214]]);
  const [tracked] = await monitor.getWatches();
  assert.deepEqual(tracked.lastResult.rows.filter(row => row.fromSellerList).map(row => [row.duty, row.sortPrice]),
    [[19272, 146451], [19502, 148214]]);
  assert.equal(tracked.lastRun.matches, 2);
  const phone = await monitor.manual({ ...settings, basis: 'phone', threshold: 130000 });
  assert.deepEqual(groupOffers(phone.rows).matches.map(row => row.sortPrice), prices);
  sellerDuty = ['31 000 ₽', '≈22 000 ₽'];
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  assert.deepEqual(messages.map(rows => rows.map(row => row.sortPrice)), [[146451, 148214], [150712]]);
});

test('does not re-notify for the same price after a temporarily unreadable duty', async () => {
  const local = memoryArea();
  const notifications = [];
  let dutyKnown = true;
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ CN';
  const settings = { product: defaultProduct, city, threshold: 50000, basis: 'total' };
  const collect = async fields => {
    const offers = [49000, 60000].map((price, index) => ({ title, url: `https://www.ozon.ru/product/${index + 801}/`,
      lines: [title, `${price} ₽`, 'В корзину', ...(dutyKnown || index ? ['Без пошлины'] : []),
        'Пункты выдачи Ozon', 'С 14 декабря', 'Входит в заказ'],
    }));
    return { ...makeComparison(offers, fields.city, fields.threshold, fields.basis, fields.product), checkedAt: Date.now(),
      coverage: [{ source: 'Ozon', blocked: 0 }] };
  };
  const api = {
    storage: { local }, alarms: { get: async () => undefined, create: async () => {} },
    notifications: { getPermissionLevel: async () => 'granted', create: async (...args) => notifications.push(args) },
  };
  const monitor = createMonitor(api, collect);
  const watch = await monitor.save(settings);
  await monitor.runWatch(watch.id);
  assert.equal(notifications.length, 1);
  dutyKnown = false;
  await monitor.runWatch(watch.id);
  assert.equal((await monitor.getWatches())[0].lastRun.matches, 0);
  dutyKnown = true;
  await monitor.runWatch(watch.id);
  assert.equal((await monitor.getWatches())[0].lastRun.matches, 1);
  assert.equal(notifications.length, 1);
});

test('shares history and sends Telegram only for new offers or a changed price', async () => {
  const url = 'https://www.ozon.ru/product/42/';
  const other = 'https://www.ozon.ru/product/43/';
  const settings = { product: defaultProduct, city, threshold: 50000, basis: 'phone', pins: `${url}\nhttps://www.ozon.ru/product/renamed-42/?sh=test` };
  assert.equal(settingsOf(settings).pins.length, 1);
  assert.throws(() => settingsOf({ ...settings, pins: 'http://www.ozon.ru/product/42/' }), /HTTPS/);
  assert.throws(() => settingsOf({ ...settings, pins: 'https://www.ozon.ru/search/?text=phone' }), /карточку/);
  const local = memoryArea();
  const alarms = new Map();
  const chromeMessages = [];
  const messages = [];
  let blocked = true;
  let promo = 51000;
  let nextTime = 100;
  let offline = false;
  let newOffer = false;
  let rejectTelegram = false;
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ CN';
  const api = {
    storage: { local },
    alarms: { get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value) },
    notifications: { getPermissionLevel: async () => blocked ? 'denied' : 'granted', create: async (...args) => chromeMessages.push(args) },
  };
  const collect = async fields => {
    assert.equal(fields.pins.length, 1);
    const offers = [[url, promo], [other, 49950]];
    if (newOffer) offers.push(['https://www.ozon.ru/product/44/', 49990]);
    const data = offline ? [] : offers.map(([url, amount]) => ({ url, title,
      lines: [city, title, `${amount} ₽`, 'В корзину', 'Без пошлины', 'Пункты выдачи Ozon', 'С 14 декабря', 'Входит в заказ'],
    }));
    return { ...makeComparison(data, city, fields.threshold, fields.basis, fields.product), checkedAt: nextTime++,
      coverage: [{ source: 'Ozon', blocked: offline ? 1 : 0, attempted: 2, checkedAt: nextTime - 1,
        issues: offline ? [{ stage: 'Карточка товара', url }] : [] }] };
  };
  const telegram = { state: async () => ({ id: 'my-chat', enabled: true }), send: async (_, settings, rows) => {
    if (rejectTelegram) throw new Error('Временная ошибка');
    messages.push(rows);
  } };
  const monitor = createMonitor(api, collect, telegram);
  const initial = await monitor.manual(settings);
  assert.equal(initial.rows.find(row => row.url === url).history.length, 1);
  promo = 49900;
  const watch = await monitor.save(settings);
  await monitor.runWatch(watch.id);
  assert.deepEqual(messages[0].map(row => [row.url, row.previousPrice]), [[url, 51000], [other, 49950]]);
  assert.equal(messages[0][0].history.length, 2);
  assert.equal(chromeMessages.length, 0);
  assert.equal((await monitor.getWatches())[0].lastRun.coverage[0].source, 'Ozon');
  blocked = false;
  rejectTelegram = true;
  promo = 49500;
  await monitor.runWatch(watch.id);
  assert.equal(chromeMessages.length, 1);
  assert.equal((await monitor.getWatches())[0].lastRun.telegramError, 'Временная ошибка');
  rejectTelegram = false;
  await monitor.runWatch(watch.id);
  assert.equal(messages.length, 2);
  assert.equal(chromeMessages.length, 1);
  await monitor.runWatch(watch.id);
  assert.equal(messages.length, 2);
  promo = 49700;
  await monitor.runWatch(watch.id);
  assert.equal(messages.length, 3);
  assert.equal(messages.at(-1)[0].sortPrice, 49700);
  assert.equal(chromeMessages.length, 1);
  newOffer = true;
  await Promise.all([monitor.runWatch(watch.id), monitor.runWatch(watch.id)]);
  assert.equal(messages.length, 4);
  assert.equal(messages.at(-1).length, 3);
  offline = true;
  await monitor.runWatch(watch.id);
  const [unavailable] = await monitor.getWatches();
  assert.equal(unavailable.lastRun.limited, true);
  assert.deepEqual(unavailable.lastResult.coverage[0].issues, [{ stage: 'Карточка товара', url }]);
  offline = false;
  await monitor.runWatch(watch.id);
  assert.equal(messages.length, 4);
});

test('pairs only the private Telegram chat with the generated code and sends one message for every result', async () => {
  const token = '123456:test_token_abcdefghijklmnopqrstuvwxyz';
  const local = memoryArea();
  const session = memoryArea();
  const calls = [];
  let incoming = [];
  const request = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    assert.ok(url.startsWith(`https://api.telegram.org/bot${token}/`));
    calls.push({ method, body: options.body });
    const result = method === 'getMe' ? { is_bot: true, username: 'saleson_example_bot' } : method === 'getUpdates' ? incoming : {};
    return { ok: true, json: async () => ({ ok: true, result }) };
  };
  const telegram = createTelegram({ storage: { local, session }, permissions: { contains: async () => true } }, request);
  const link = await telegram.prepare(token);
  assert.deepEqual(Object.keys(link), ['url']);
  const code = new URL(link.url).searchParams.get('start');
  incoming = [{ message: { chat: { type: 'group', id: 1 }, text: `/start ${code}` } }];
  await assert.rejects(telegram.connect(), /Старт/);
  incoming.push({ message: { chat: { type: 'private', id: 2 }, text: '/start old' } }, { message: { chat: { type: 'private', id: 3 }, text: `/start ${code}` } });
  assert.deepEqual(await telegram.connect(), { username: 'saleson_example_bot', enabled: true });
  assert.equal((await telegram.state()).chatId, 3);
  const settings = { product: defaultProduct, city, threshold: 50000, basis: 'phone' };
  const row = { url: 'https://www.ozon.ru/product/42/', source: 'Ozon', seller: 'Oasis & Co', sellerRating: { value: 4.9, scale: 5 }, version: 'CN', sortPrice: 49100,
    previousPrice: 49900, duty: 5000, shipping: 0, approximateDuty: true, best: { price: 49100, condition: 'С банками', subtotal: 54100 } };
  await telegram.test();
  await telegram.send(await telegram.state(), settings, [row, { ...row, url: 'https://www.ozon.ru/product/43/' }]);
  const message = JSON.parse(calls.at(-1).body);
  assert.equal(message.chat_id, 3);
  assert.match(message.text, /Найдено 2/);
  assert.match(message.text, /Oasis &amp; Co/);
  assert.match(message.text, /★ 4,9 \/ 5/);
  assert.match(message.text, /было 49\s900/);
  assert.match(message.text, /product\/43\//);
  const many = Array.from({ length: 60 }, (_, i) => ({ ...row, url: `https://www.ozon.ru/product/${1000 + i}/` }));
  await telegram.send(await telegram.state(), settings, many);
  assert.equal(calls.at(-1).method, 'sendDocument');
  assert.match(await calls.at(-1).body.get('document').text(), /product\/1059\//);
  await telegram.toggle(false);
  assert.equal((await telegram.status()).enabled, false);
  await telegram.disconnect();
  assert.equal(await telegram.status(), null);
});

test('groups below-budget offers with unknown delivery together, including previously saved results', () => {
  const title = 'Смартфон vivo X300 Pro 12/512 ГБ';
  const data = [
    { price: 52326, duty: 5806, delivery: false }, { price: 52400, duty: 5800, delivery: true },
    { price: 53282, duty: 5949, delivery: false },
  ].map((item, index) => ({
    title, url: `https://www.wildberries.ru/catalog/${index + 10}/detail.aspx`,
    lines: ['Казань', title, `${item.price} ₽`, `Пошлина +${item.duty} ₽`, 'В корзину', ...(item.delivery ? ['В пункт выдачи бесплатно'] : [])],
    description: 'Китайская версия. Не глобальная версия. Установлена глобальная прошивка.',
  }));
  const { matches, others } = groupOffers(makeComparison(data, city, 59000).rows);
  assert.deepEqual(matches.map(row => [row.subtotal, row.shipping]), [[58132, null], [58200, 0]]);
  assert.deepEqual(others.map(row => row.subtotal), [59231]);
  assert.ok([...matches, ...others].every(row => row.version === 'CN'));
  const legacy = { ...matches[0], potentiallyBelow: false, needsPriceConfirmation: true };
  assert.deepEqual(groupOffers([legacy]).matches, [legacy]);
  assert.equal(groupOffers([{ ...legacy, duty: null }]).matches.length, 0);
  const withoutDuty = { ...data[0], lines: data[0].lines.filter(line => !line.startsWith('Пошлина')) };
  assert.equal(groupOffers(makeComparison([withoutDuty], city, 59000).rows).matches.length, 0);
  const [global] = makeComparison([{ ...data[0], description: 'Международная версия, меню на русском.' }], city, 59000).rows;
  const [rostest] = makeComparison([{ ...data[0], description: 'Российская версия Ростест (EAC).' }], city, 59000).rows;
  assert.equal(global.version, 'Global');
  assert.equal(rostest.version, 'RU');
});

test('cancelling while polling closes the scan tab and cancels queued manual work', async () => {
  const controller = new AbortController();
  const opened = new Promise(resolve => {
    globalThis.chrome = { tabs: {
      create: async () => ({ id: 8 }), update: async () => assert.fail('unexpected page'),
      get: async () => { resolve(); return { status: 'loading' }; },
      remove: async id => { assert.equal(id, 8); closed += 1; },
    } };
  });
  let closed = 0;
  try {
    const scan = scanMarket(marketplaces[0], city, [], () => {}, defaultProduct, controller.signal);
    await opened;
    controller.abort();
    await assert.rejects(scan, { name: 'AbortError' });
    assert.equal(closed, 1);
  } finally { delete globalThis.chrome; }
  const settings = { city, threshold, product: defaultProduct };
  let finish;
  let calls = 0;
  const wait = new Promise(resolve => { finish = resolve; });
  const monitor = createMonitor({}, async () => { calls += 1; await wait; });
  const first = monitor.manual(settings);
  const cancelled = new AbortController();
  const second = monitor.manual(settings, { signal: cancelled.signal });
  cancelled.abort();
  finish();
  await first;
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('adds a same-origin shop and streams a checked card', async () => {
  const shop = shopSettings({ site: 'shop.example', name: 'Магазин', template: '/search?q={query}' });
  const title = 'vivo X300 Pro 512 ГБ';
  const url = `${shop.site}/phone`;
  const tab = { id: 80, status: 'complete' };
  const visited = [];
  const found = [];
  const goto = href => { visited.push(href); tab.url = href; return tab; };
  assert.equal(shopLink('https://different.example/item', shop), null);
  assert.throws(() => shopSettings({ site: shop.site, template: 'https://different.example/?q={query}' }));
  globalThis.chrome = {
    permissions: { contains: async () => true },
    tabs: { create: async ({ url }) => goto(url), update: async (_, { url }) => goto(url), get: async () => tab, remove: async () => {} },
    scripting: { executeScript: async ({ args }) => [{ result: args[0] === 'search' ? { entries: [{ title, url }] }
      : { title, price: 48900, description: 'Глобальная версия.' } }] },
  };
  try {
    await scanShop(shop, city, defaultProduct, () => {}, undefined, card => found.push(card));
    assert.equal(visited.length, 2);
    const [row] = makeComparison(found, city, 50000, 'phone').rows;
    assert.deepEqual([row.source, row.version, row.price, row.potentiallyBelow, row.region], ['Магазин', 'Global', 48900, true, false]);
  } finally { delete globalThis.chrome; }
});
