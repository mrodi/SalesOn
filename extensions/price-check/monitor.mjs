import { defaultProduct, productName, storageLabel, storageOptions, versions } from './catalog.mjs';
import { scanMarket, scanPrices } from './browser.mjs';
import { canCheckThreshold, cardLink, extractGoodsOffer, groupOffers, makeComparison, marketplaces, matchesThreshold, offerKey, offerRowKey } from './market.mjs';
import { historyKey, productKey, recordPrices } from './history.mjs';
import { disabledShops, savedShops, shopLink } from './shops.mjs';
import { goodsLookup, inGoodsPriceRange } from './goods.mjs';

export const intervals = [5, 10, 15, 30, 60, 120, 360, 720, 1440];
export const watchKey = 'saleson-watches';
export const alarmPrefix = 'saleson-watch:';
export const alertPrefix = 'saleson-price:';
const rub = value => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(value);

export function settingsOf(fields) {
  const { product = defaultProduct, city = '', minimumPrice = 0, threshold, basis = 'phone', interval = 10, pins = [] } = fields;
  const brand = String(product.brand ?? '').trim();
  const model = String(product.model ?? '').trim();
  const storage = Number(product.storage);
  const version = product.version;
  const town = String(city).trim();
  const target = Number(threshold);
  const minimum = Number(minimumPrice);
  const period = Number(interval);
  if (!Number.isSafeInteger(minimum) || minimum < 0) throw new Error('Минимальная цена должна быть целым числом от 0 ₽.');
  if (!brand || brand.length > 35 || !model || model.length > 60 || !town || town.length > 60
      || !storageOptions.includes(storage) || !Object.hasOwn(versions, version)
      || !['phone', 'total'].includes(basis) || !Number.isSafeInteger(target) || target <= 0 || !intervals.includes(period)) {
    throw new Error('Проверьте бренд, модель, город, предельную цену и интервал.');
  }
  const unique = new Map();
  const links = typeof pins === 'string' ? pins.split(/\r?\n/u).map(line => line.trim()).filter(Boolean) : pins;
  if (!Array.isArray(links) || links.length > 10) throw new Error('Можно закрепить до 10 карточек, по одной ссылке на строку.');
  for (const link of links) {
    const url = typeof link === 'string' && link.length <= 2048 && URL.canParse(link) ? new URL(link) : null;
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Укажите полную HTTPS-ссылку на карточку товара.');
    const known = cardLink(url.href);
    if (!known && marketplaces.some(source => source.host.replace(/^www\./u, '') === url.hostname.replace(/^www\./u, ''))) {
      throw new Error('Откройте карточку товара и скопируйте её ссылку из адресной строки.');
    }
    url.hash = '';
    const href = known?.url ?? url.href;
    unique.set(offerKey(href), href);
  }
  return { product: { brand, model, storage, version }, city: town, minimumPrice: minimum, threshold: target, basis, interval: period, pins: [...unique.values()] };
}

export async function collectPrices(settings, progress, signal, partial) {
  const { city, minimumPrice = 0, threshold, basis, product, pins = [] } = settings;
  const pinned = new Set(pins.map(offerKey));
  const compare = captures => {
    const result = makeComparison(captures, city, threshold, basis, product, minimumPrice);
    return { ...result, rows: result.rows.map(row => ({ ...row, pinned: pinned.has(offerRowKey(row)) })) };
  };
  const live = [];
  const onCard = partial && (capture => {
    live.push(capture);
    partial({ ...compare(live), coverage: [], checkedAt: Date.now() });
  });
  const [shops, disabled] = await Promise.all([savedShops(), disabledShops()]);
  if ([...marketplaces, ...shops].every(shop => disabled.has(shop.id))) throw new Error('Отметьте хотя бы один магазин для проверки.');
  const scans = await scanPrices(city, product, progress, signal, onCard, shops, pins, disabled, undefined, minimumPrice);
  const comparison = compare(scans.flatMap(scan => scan.captures));
  const coverage = scans.map(({ source, attempted, blocked, issues, searchUrl, error, captures, checkedAt }) => {
    const { rows } = compare(captures);
    return { source, attempted, blocked, issues, searchUrl, error, checkedAt, matched: rows.filter(row => !row.fromSellerList).length,
      deals: groupOffers(rows).matches.length };
  });
  const missing = pins.filter(url => !cardLink(url) && !shops.some(shop => shopLink(url, shop) === url));
  if (missing.length) coverage.push({ source: 'Закреплённые карточки', attempted: 0, blocked: missing.length,
    issues: missing.map(url => ({ stage: 'Магазин карточки не подключён', url })),
    matched: 0, deals: 0, checkedAt: Date.now(), error: 'Добавьте сайт ссылки в список магазинов.' });
  const skippedPins = pins.filter(url => {
    const shop = cardLink(url)?.source ?? shops.find(shop => shopLink(url, shop) === url);
    return shop && disabled.has(shop.id);
  }).length;
  return { ...comparison, coverage, skippedPins, checkedAt: Date.now() };
}

function goodsSearchOf(query) {
  const value = typeof query === 'string' ? query.trim() : '';
  const direct = value.length <= 2048 && cardLink(value);
  if (!direct && /^https?:\/\//iu.test(value)) throw new Error('Вставьте полную ссылку на карточку товара поддерживаемого магазина.');
  return direct ? { query: `Карточка ${direct.source.name}`, directUrl: value, pattern: '.', matches: () => true } : goodsLookup(value);
}

function goodsWatchSettings({ query, city = '', minimumPrice = null, maximumPrice = null, interval = 10 }) {
  const search = goodsSearchOf(query);
  if ([minimumPrice, maximumPrice].some(price => price !== null && (!Number.isFinite(price) || price < 0))
    || (minimumPrice !== null && maximumPrice !== null && minimumPrice > maximumPrice)) {
    throw new Error('Проверьте диапазон цен.');
  }
  if (minimumPrice === null && maximumPrice === null) throw new Error('Укажите цену от или до для отслеживания.');
  if (typeof city !== 'string' || city.trim().length > 60 || !intervals.includes(interval)) {
    throw new Error('Проверьте город и интервал отслеживания.');
  }
  return { kind: 'goods', query: search.directUrl ?? search.query, city: city.trim(), minimumPrice, maximumPrice, interval };
}

function watchKeyOf(settings) {
  if (settings.kind !== 'goods') return productKey(settings);
  const query = cardLink(settings.query) ? offerKey(settings.query) : settings.query.toLowerCase();
  return JSON.stringify(['goods', query, settings.city.toLowerCase()]);
}

export async function collectGoods({ query, city, minimumPrice, maximumPrice }, progress, signal, partial) {
  const lookup = { ...goodsSearchOf(query), minimumPrice, maximumPrice };
  city = typeof city === 'string' ? city.trim() : '';
  if (city.length > 60) throw new Error('Проверь город поиска в фильтрах смартфонов.');
  const offers = new Map();
  const getRows = () => [...offers.values()].sort((left, right) => left.best.price - right.best.price);
  const onCard = capture => {
    const offer = extractGoodsOffer(capture, city, lookup);
    if (!offer) return;
    offers.set(offerKey(offer.url), offer);
    partial?.({ query: lookup.query, rows: getRows(), coverage: [] });
  };
  let scans;
  if (lookup.directUrl) {
    const { source } = cardLink(lookup.directUrl);
    scans = [await scanMarket(source, city, [], progress ?? (() => {}), undefined, signal, onCard, lookup)];
  } else {
    const [shops, disabled] = await Promise.all([savedShops(), disabledShops()]);
    if ([...marketplaces, ...shops].every(shop => disabled.has(shop.id))) throw new Error('Отметь хотя бы один магазин для проверки.');
    scans = await scanPrices(city, undefined, progress, signal, onCard, shops, [], disabled, lookup);
  }
  const rows = getRows();
  const coverage = scans.map(({ source, attempted, blocked, issues, searchUrl, error, checkedAt, trace }) => {
    const matched = rows.filter(row => row.source === source);
    for (const row of matched) trace?.push({ stage: 'В таблице', sku: offerKey(row.url).split(':')[1], url: row.url,
      price: row.price, best: row.best.price, condition: row.best.condition });
    return { source, attempted, blocked, issues, searchUrl, error, checkedAt, matched: matched.length, ...(trace && { trace }) };
  });
  return { query: lookup.query, rows, coverage, checkedAt: Date.now() };
}

export function createMonitor(api, collect = collectPrices, telegram, collectGoodsPrices = collectGoods) {
  const active = new Map();
  let metadata = Promise.resolve();
  let scans = Promise.resolve();

  function update(callback) {
    const result = metadata.then(callback);
    metadata = result.catch(() => {});
    return result;
  }

  function queue(callback) {
    const result = scans.then(callback);
    scans = result.catch(() => {});
    return result;
  }

  async function getWatches() {
    return (await api.storage.local.get(watchKey))[watchKey] ?? [];
  }

  const setWatches = watches => api.storage.local.set({ [watchKey]: watches });

  async function remember(settings, comparison) {
    const stored = (await api.storage.local.get(historyKey))[historyKey] ?? {};
    const { output, data } = recordPrices(stored, productKey(settings), comparison);
    await api.storage.local.set({ [historyKey]: data });
    return output;
  }

  async function ensureAlarm(watch, reset = false) {
    const name = alarmPrefix + watch.id;
    if (!watch.enabled) {
      await api.alarms.clear(name);
      return;
    }
    const existing = await api.alarms.get(name);
    if (reset || existing?.periodInMinutes !== watch.settings.interval) {
      await api.alarms.create(name, { periodInMinutes: watch.settings.interval });
    }
  }

  function restore() {
    return update(async () => {
      const watches = await getWatches();
      await Promise.all(watches.map(watch => ensureAlarm(watch)));
    });
  }

  async function notify(watch, matches) {
    const { product, basis } = watch.settings;
    const [row] = matches;
    const goods = watch.settings.kind === 'goods';
    const name = goods ? (cardLink(watch.settings.query) ? row.title : watch.settings.query) : productName(product);
    const title = `${name} · найдено ${matches.length}`;
    const pendingDelivery = basis === 'total' && row.shipping == null;
    const what = goods ? 'за товар' : basis === 'phone' ? 'за телефон' : pendingDelivery ? 'по известным расходам' : 'с пошлиной и доставкой';
    const storage = goods ? '' : ` · ${storageLabel(row.storage)}`;
    const condition = row.best.condition ? ` · ${row.best.condition}` : '';
    const duty = row.duty === null ? '' : ` · пошлина ${row.approximateDuty ? '≈' : ''}${rub(row.duty)}`;
    const timing = row.timeLeft ? ` · до конца акции было ${row.timeLeft}` : '';
    const note = basis === 'total' && row.approximateDuty ? 'примерно ' : pendingDelivery || row.fromSellerList ? 'от ' : '';
    if ((await api.notifications.getPermissionLevel()) !== 'granted') throw new Error('Chrome блокирует уведомления.');
    await api.notifications.create(alertPrefix + watch.id, {
      type: 'basic', iconUrl: 'notification.png', title,
      message: `Минимум ${note}${rub(row.sortPrice)} ${what} · ${row.source}${storage}${condition}${duty}${timing}. Нажмите, чтобы открыть список.`,
    });
  }

  async function deliver(prices, matches, comparable, unverified, complete, send, priceChanged = (price, previous) => price < previous) {
    const next = new Map(prices ?? []);
    if (!matches.length && complete) {
      for (const key of next.keys()) if (!unverified.has(key)) next.delete(key);
    }
    const eligible = new Set(matches.map(offerRowKey));
    for (const row of comparable) if (!eligible.has(offerRowKey(row))) next.delete(offerRowKey(row));
    const changed = matches.some(row => {
      const previous = next.get(offerRowKey(row));
      return previous === undefined || priceChanged(row.sortPrice, previous);
    });
    if (changed) {
      try { await send(); } catch (error) { return { prices: [...next], error: error.message }; }
    }
    for (const row of matches) next.set(offerRowKey(row), row.sortPrice);
    return { prices: [...next].slice(-200), sent: changed };
  }

  function runWatch(id) {
    if (active.has(id)) return active.get(id);
    const result = queue(async () => {
      const watch = (await getWatches()).find(item => item.id === id && item.enabled);
      if (!watch) return;
      let output;
      let error;
      const goods = watch.settings.kind === 'goods';
      try {
        output = await (goods ? collectGoodsPrices : collect)(watch.settings);
        if (goods && output) output = { ...output, rows: output.rows.map(row => ({ ...row, sortPrice: row.best.price })) };
      } catch (failure) {
        error = failure.message;
      }
      await update(async () => {
        const watches = await getWatches();
        const current = watches.find(item => item.id === id && item.enabled && item.revision === watch.revision);
        if (!current) return;
        if (output && !goods) output = await remember(current.settings, output);
        const rows = output?.rows ?? [];
        const matches = goods ? rows.filter(row => inGoodsPriceRange(row.sortPrice, current.settings)) : groupOffers(rows).matches;
        const comparable = goods ? rows : rows.filter(item => canCheckThreshold(item, current.settings.basis));
        const unverified = new Set(goods ? [] : rows.filter(item => !canCheckThreshold(item, current.settings.basis)).map(offerRowKey));
        current.lastRun = output ? {
          checkedAt: output.checkedAt, price: (goods ? matches : comparable)[0]?.sortPrice ?? null,
          rows: output.rows.length, matches: matches.length, coverage: output.coverage,
          limited: output.coverage.some(source => source.blocked || source.error),
        } : { checkedAt: Date.now(), price: null, rows: 0, error };
        if (output) {
          const snapshot = { ...output, rows: output.rows.map(({ history, ...row }) => row) };
          current.lastResult = snapshot;
          const complete = !current.lastRun.limited && (goods || comparable.length > 0);
          const legacy = current.lastAlert?.rearmed ? [] : current.lastAlert?.results?.rows.map(row => [offerRowKey(row), row.sortPrice]);
          const chromeDelivery = await deliver(current.chromePrices ?? legacy, matches, comparable, unverified, complete,
            () => notify(current, matches), goods ? (price, earlier) => price !== earlier : undefined);
          current.chromePrices = chromeDelivery.prices;
          current.lastRun.notificationError = chromeDelivery.error;
          let notified = chromeDelivery.sent;
          const config = await telegram?.state();
          if (config?.enabled) {
            const previous = current.telegramState?.id === config.id ? current.telegramState.prices : [];
            const delivery = await deliver(previous, matches, comparable, unverified, complete,
              () => telegram.send(config, current.settings, matches), (price, earlier) => price !== earlier);
            current.telegramState = { id: config.id, prices: delivery.prices };
            current.lastRun.telegramError = delivery.error;
            notified ||= delivery.sent;
          }
          if (notified) current.lastAlert = { results: { ...snapshot, rows: matches.map(({ history, ...row }) => row) } };
        }
        await setWatches(watches);
      });
    });
    const finished = result.finally(() => active.delete(id));
    active.set(id, finished);
    return finished;
  }

  async function save(fields, id) {
    const goods = fields.kind === 'goods';
    const settings = goods ? goodsWatchSettings(fields) : settingsOf(fields);
    const watch = await update(async () => {
      const watches = await getWatches();
      const same = watches.find(item => watchKeyOf(item.settings) === watchKeyOf(settings));
      const existing = id ? watches.find(item => item.id === id) : same;
      if (id && !existing) throw new Error('Наблюдение уже удалено.');
      if (existing && (existing.settings.kind === 'goods') !== goods) throw new Error('Тип отслеживания изменить нельзя.');
      if (same && existing && same.id !== existing.id) throw new Error('Такой товар уже отслеживается.');
      const keep = existing && same === existing && (goods
        ? existing.settings.minimumPrice === settings.minimumPrice && existing.settings.maximumPrice === settings.maximumPrice
        : existing.settings.threshold === settings.threshold && (existing.settings.minimumPrice ?? 0) === settings.minimumPrice
          && existing.settings.basis === settings.basis);
      const item = { ...(keep ? existing : {}), id: existing?.id ?? crypto.randomUUID(), enabled: true, settings, revision: crypto.randomUUID() };
      if (existing) watches.splice(watches.indexOf(existing), 1, item);
      else watches.push(item);
      await setWatches(watches);
      await ensureAlarm(item, true);
      return item;
    });
    const previous = active.get(watch.id);
    if (previous) previous.catch(() => {}).then(() => runWatch(watch.id)).catch(console.error);
    else runWatch(watch.id).catch(console.error);
    return watch;
  }

  function change(id, action) {
    return update(async () => {
      const watches = await getWatches();
      const watch = watches.find(item => item.id === id);
      if (!watch) return;
      if (action === 'delete') {
        await api.alarms.clear(alarmPrefix + id);
        await api.notifications.clear(alertPrefix + id).catch(() => {});
        await setWatches(watches.filter(item => item.id !== id));
      } else {
        watch.enabled = !watch.enabled;
        watch.revision = crypto.randomUUID();
        await setWatches(watches);
        await ensureAlarm(watch, true);
      }
    });
  }

  async function openOffer(notificationId) {
    const id = notificationId.slice(alertPrefix.length);
    const watch = (await getWatches()).find(item => item.id === id);
    if (!watch) return;
    const url = new URL(api.runtime.getURL('index.html'));
    url.searchParams.set('watch', id);
    await api.tabs.create({ url: url.href });
  }

  return { restore, getWatches, runWatch, save, change, openOffer,
    manualGoods: (fields, { signal, progress, partial } = {}) => queue(() => {
      signal?.throwIfAborted();
      return collectGoodsPrices(fields, progress, signal, partial);
    }),
    manual: (fields, { signal, progress, partial } = {}) => queue(async () => {
      signal?.throwIfAborted();
      const settings = settingsOf(fields);
      const output = await collect(settings, progress, signal, partial);
      signal?.throwIfAborted();
      return output && update(() => {
        signal?.throwIfAborted();
        return remember(settings, output);
      });
    }),
  };
}
