import { delay } from './browser.mjs';
import { productName, storageLabel } from './catalog.mjs';
import { configurations, matchesPhoneOffer, versionOf } from './market.mjs';
import { goodsLookup, inGoodsPriceRange } from './goods.mjs';

export const resaleOrigin = 'https://www.avito.ru';

export function avitoGoodsSearchUrl(query, { minimumPrice, maximumPrice }) {
  if (URL.canParse(query)) throw new Error('Для поиска на Авито введите название товара.');
  const search = new URL('/all', resaleOrigin);
  search.searchParams.set('q', goodsLookup(query).query);
  if (minimumPrice != null) search.searchParams.set('pmin', String(Math.ceil(minimumPrice)));
  if (maximumPrice != null) search.searchParams.set('pmax', String(Math.floor(maximumPrice)));
  if (minimumPrice != null && maximumPrice != null && Math.ceil(minimumPrice) > Math.floor(maximumPrice)) {
    throw new Error('Для поиска на Авито диапазон должен включать цену в целых рублях.');
  }
  return search.href;
}
const phonesPath = '/all/telefony/mobile-ASgBAgICAUSwwQ2I_Dc';
const listingLimit = 10;
const newState = /^(?:состояние\s*[:：]\s*)?нов(?:ый|ое)(?:\s*[,·•.;:]|\n|\s*$)/iu;
const usedState = /^(?:б\s*\/\s*у|бывш\p{L}*\s+в употреблении|отличное|хорошее|удовлетворительное)(?:\s*[,·•.;:]|\n|\s*$)/iu;
const newDescription = /(?:^|[.!?\n])\s*(?:(?:абсолютно|совершенно)\s+)?нов(?:ый|ое)(?!\p{L})/iu;
const seal = /(?<!\p{L})(?:запечатан\p{L}*|нераспечатан\p{L}*|нераспакован\p{L}*|невскрыт\p{L}*|без вскрытия|в заводских пломбах|не\s+(?:вскрыт\p{L}*|вскрыва\p{L}*|распечатыва\p{L}*|распаковыва\p{L}*|распакован\p{L}*|распечатан\p{L}*|открыва\p{L}*)|пломб\p{L}*\s+(?:цел\p{L}*|на месте|не нарушен\p{L}*))(?!\p{L})/iu;
const negated = /(?<!\p{L})не\s+(?:вскрыва\p{L}*|распечатыва\p{L}*|распаковыва\p{L}*|открыва\p{L}*|вскрыт\p{L}*|распечатан\p{L}*|распакован\p{L}*|открыт\p{L}*|активирова\p{L}*|использова\p{L}*)(?!\p{L})/giu;
const opened = /(?<!\p{L})(?:вскры(?:ва[лн]|л|т(?!ь))\p{L}*|распечата[нл]\p{L}*|распакова[нл]\p{L}*|откры(?:ва[лн]|л|т(?!ь))\p{L}*|активирован\p{L}*|б\s*\/\s*у|витринн\p{L}*|восстановлен\p{L}*|не\s+запечатан\p{L}*|пломб\p{L}*\s+(?:нарушен\p{L}*|сорван\p{L}*))(?!\p{L})/iu;
const conditionalPrice = /(?:первоначальный взнос|цена (?:за месяц|по trade.in|при обмене|за комплектующие)|только обмен|(?:цена|сумма)\s+(?:указана\s+)?(?:за\s+)?(?:бронь|задаток|предоплату))/iu;
const lookalikes = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };

function normalizeDescription(text) {
  return text.toLowerCase().replace(/\p{L}+/gu, word => /\p{Script=Cyrillic}/u.test(word)
    ? word.replace(/[abcehkmoptxy]/gu, letter => lookalikes[letter]) : word);
}

function resaleVersion(text) {
  const versionText = normalizeDescription(text)
    .replace(/(?:^|[.!?])\s*(?:также\s+)?есть\s+(?:ростест|[еe][аa][сc]|(?:китайская|российская|глобальная)\s+версия)(?!\p{L})/gu, ' ')
    .replace(/версия\s*[:：]?\s+(китайская|российская|глобальная)(?!\p{L})/gu, '$1 версия')
    .replace(/версия\s*[:：]\s*россия(?!\p{L})/gu, 'российская версия')
    .replace(/(?<!\p{L})[еe][аa][сc](?!\p{L})/gu, 'eac')
    .replace(/(?<!\p{L})[рp][сc][тt](?!\p{L})/gu, 'рст');
  const withoutCertification = versionOf(versionText.replace(/\beac\b/gu, ' '));
  return withoutCertification === 'CN' ? 'CN' : versionOf(versionText);
}

export function resaleListingUrl(value, goods = false) {
  if (!value || !URL.canParse(value, resaleOrigin)) return null;
  const url = new URL(value, resaleOrigin);
  const listing = goods ? /^\/[a-z\d_-]+\/[a-z\d_-]+\/[a-z\d_-]+_\d{7,15}\/?$/iu : /^\/[a-z\d_-]+\/telefony\/[a-z\d_-]+_\d{7,15}\/?$/iu;
  if (!isAvitoUrl(url) || !listing.test(url.pathname)) return null;
  return `${resaleOrigin}${url.pathname.replace(/\/$/u, '')}`;
}

const likeNewState = /^(?:как нов(?:ый|ое|ая)|состояние нов(?:ого|ой))(?:\s*[,·•.;:]|\n|\s*$)/iu;
const likeNewDescription = /(?:^|[.!?\n]|состояние\s*[:：—])\s*(?:состояние нов(?:ого|ой)|в состоянии нов(?:ого|ой)|как нов(?:ый|ое|ая)|без следов (?:эксплуатации|использования))(?!\p{L})/iu;
const newGoodsDescription = /(?:^|[.!?\n])\s*(?:(?:абсолютно|совершенно)\s+)?нов(?:ый|ое|ая|ые)(?!\p{L})/iu;

function avitoGoodsCondition(state, description = '') {
  const declared = (state ?? '').trim().replace(/^состояние(?:\s+товара)?\s*[:：]\s*/iu, '');
  if (likeNewState.test(declared)) return 'Б/у · как новый';
  if (/^(?:хорошее|удовлетворительное|плохое|неисправное|на запчасти)(?!\p{L})/iu.test(declared)) return null;
  if (usedState.test(declared)) return likeNewDescription.test(description) ? 'Б/у · как новый' : null;
  if (/^нов(?:ый|ое|ая|ые)(?:\s*[,·•.;:]|\n|\s*$)/iu.test(declared)
      || (!declared && newGoodsDescription.test(description))) return 'Новый';
  if (!declared && likeNewDescription.test(description)) return 'Б/у · как новый';
  return null;
}

function isAvitoUrl(url) {
  return /^https:\/\/(?:www\.)?avito\.ru$/u.test(url.origin) && !url.username && !url.password;
}

function assessResaleOffer({ title, url, price, state, place, description, storage, unavailable }, product) {
  const listingUrl = resaleListingUrl(url);
  if (unavailable) return { reason: 'объявление снято или товар продан' };
  if (!listingUrl || !title || !matchesPhoneOffer(title, product)) return { reason: 'другая модель или аксессуар' };
  if (!Number.isSafeInteger(price) || price <= 0) return { reason: 'цена не подтверждена' };
  if (!description) return { reason: 'описание не прочитано' };
  const body = normalizeDescription(description);
  const text = `${normalizeDescription(title)} ${body}`;
  if (conditionalPrice.test(text)) return { reason: 'цена указана с условием' };
  if (opened.test(text.replace(negated, ' '))) return { reason: 'указано вскрытие или использование' };
  const declaredState = state?.trim() ?? '';
  if (usedState.test(declaredState) || !(newState.test(declaredState) || (!declaredState && newDescription.test(body)))) {
    return { reason: 'состояние «новый» не подтверждено' };
  }
  if (!seal.test(text)) return { reason: 'запечатанная упаковка не подтверждена' };
  const memory = body.match(/(?:встроенн\p{L}*\s+памят\p{L}*|накопител\p{L}*)\s*(?::|—)?\s*(\d{1,4}\s*(?:гб|gb|тб|tb))(?!\p{L})/u)?.[1];
  const sizes = configurations([title, storage, memory].filter(Boolean).join(' '));
  if (product.storage && (sizes.length !== 1 || sizes[0].storage !== product.storage)) return { reason: 'объём памяти не совпал или не указан' };
  const version = resaleVersion(text);
  if (product.version !== 'any' && product.version !== version) return { reason: 'версия не совпала или не указана' };
  return { offer: { url: listingUrl, title, price, place, version } };
}

export function resaleOffer(card, product) {
  return assessResaleOffer(card, product).offer ?? null;
}

// Chrome serializes this DOM reader for injection into the selected Avito tab.
export function inspectResalePage(mode, expectedPath, pageNumber) {
  if (!/^https:\/\/(?:www\.)?avito\.ru$/u.test(location.origin)) return;
  const main = document.querySelector('main') ?? document.body;
  const text = main?.innerText ?? '';
  const blocked = /(?:captcha|challenge|blocked)/iu.test(location.pathname)
    || /(?:доступ (?:ограничен|временно закрыт)|вы не робот|проверяем браузер|подозрительн\p{L}+ активност\p{L}*|access denied|too many requests)/iu.test(`${document.title}\n${text.slice(0, 500)}`);
  if (blocked) return { blocked: true };
  const url = new URL(location.href);
  const path = url.pathname.replace(/\/$/u, '');
  const visible = (root, selector) => [...root.querySelectorAll(selector)].find(node => node.getClientRects().length);
  const value = (root, selector) => visible(root, selector)?.innerText.trim() ?? '';
  const priceInRubles = raw => {
    const match = raw.match(/^(\d{1,3}(?:[ \u00a0\u202f\u2009\u2006]\d{3})+|\d+)\s*₽$/u);
    return match ? Number(match[1].replace(/\D/gu, '')) : 0;
  };
  const heading = value(main, 'h1');
  const searchGoods = mode === 'goods-search' || mode === 'goods-filter-new';
  let newOption;
  if (searchGoods) {
    newOption = [...document.querySelectorAll('label, [role="checkbox"], [role="radio"], input[aria-label], button[aria-pressed]')].find(element => {
      const name = element.getAttribute('aria-label') || element.innerText;
      if (!element.getClientRects().length || !/^нов(?:ое|ый|ые)(?:\s*\(?\d[\d\s]*\)?)?$/iu.test(name.trim())) return false;
      let section = element.parentElement;
      for (let depth = 0; section && depth < 5; depth += 1, section = section.parentElement) {
        const label = section.getAttribute('aria-label') ?? section.innerText.split('\n')[0]?.trim();
        if (/^состояние(?: товара)?\s*[:：]?$/iu.test(label ?? '')) return true;
      }
      return false;
    });
  }
  const newControl = newOption?.control ?? newOption?.querySelector('input, [role="checkbox"], [role="radio"]') ?? newOption;
  const newOnly = newControl?.checked === true || newControl?.getAttribute('aria-checked') === 'true'
    || newControl?.getAttribute('aria-pressed') === 'true';
  if (mode === 'goods-filter-new') {
    if (!newOption) return;
    if (newOnly) return { active: true };
    newOption.click();
    const filterForm = newOption.closest('form, aside, [data-marker="filters"], [data-marker="catalog-filters"]');
    const apply = filterForm && [...filterForm.querySelectorAll('button')].find(button =>
      button.getClientRects().length && !button.disabled && /^показать\s+(?:(?:[\d\s]+\s+)?объявлени\p{L}*|(?:[\d\s]+\s+)?результат\p{L}*)$/iu.test(button.innerText.trim()));
    apply?.click();
    return { requested: true };
  }
  if (mode === 'search' || searchGoods) {
    if ((url.searchParams.get('p') ?? '1') !== pageNumber || document.readyState === 'loading') return;
    const catalog = document.querySelector('[data-marker="catalog-serp"]') ?? document;
    const entries = [...catalog.querySelectorAll('[data-marker="item"], [data-item-id][itemscope]')].flatMap(card => {
      const link = visible(card, 'a[data-marker="item-title"][href], [data-marker="item-title"] a[href]')
        ?? visible(card, 'a:has(h2), h2 a[href], a[itemprop="url"]:has([itemprop="name"])');
      const title = value(card, '[itemprop="name"], h2') || link?.innerText.trim();
      const shownPrice = value(card, '[data-marker="item-price-value"]') || value(card, '[data-marker="item-price"]');
      const currency = card.querySelector('meta[itemprop="priceCurrency"]')?.content;
      const structuredPrice = Number(card.querySelector('meta[itemprop="price"]')?.content);
      const price = priceInRubles(shownPrice) || (currency === 'RUB' && structuredPrice > 0 ? structuredPrice : null);
      const state = value(card, '[data-marker="item-specific-params"]');
      const description = value(card, '[data-marker="item-description"]') || card.querySelector('meta[itemprop="description"]')?.content;
      return title && link?.href ? [{ title, price, state, url: link.href, place: value(card, '[data-marker="item-location"]'),
        ...(description && { description }) }] : [];
    });
    const next = [...document.querySelectorAll('a[href*="p="]')].find(link => {
      if (!URL.canParse(link.href, location.href)) return false;
      const target = new URL(link.href, location.href);
      return target.origin === url.origin && target.pathname === url.pathname && target.searchParams.get('q') === url.searchParams.get('q')
        && target.searchParams.get('p') === String(Number(pageNumber) + 1);
    })?.href;
    const filter = searchGoods ? { newOnly, url: url.href, documentStart: performance.timeOrigin } : {};
    if (entries.length) return { entries, next, ...filter };
    if (/ничего не найдено|объявлени[йя] не найдено|нет объявлений|(?:^|\n)0\s+объявлений/iu.test(text)
        && (heading || catalog !== document)) return { entries, ...filter };
    return;
  }

  const goods = mode === 'goods-card';
  const listing = goods ? /^\/[a-z\d_-]+\/[a-z\d_-]+\/[a-z\d_-]+_(\d{7,15})$/iu : /^\/[a-z\d_-]+\/telefony\/[a-z\d_-]+_(\d{7,15})$/iu;
  const listingId = expectedPath.match(/_(\d{7,15})$/u)?.[1];
  if (!listingId || path.match(listing)?.[1] !== listingId) return;
  const availability = main.querySelector('meta[itemprop="availability"]')?.content;
  if (/^(?:объявление (?:в архиве|снято|закрыто|не найдено)|товар (?:продан|забронирован)|продано|забронировано)[.!]?$/imu.test(text.slice(0, 1000))
      || /\/(?:SoldOut|OutOfStock|Discontinued)$/iu.test(availability ?? '')) return { unavailable: true };
  if (!heading) return;
  const currency = main.querySelector('meta[itemprop="priceCurrency"]')?.content;
  const priceWidget = visible(main, '[data-marker="item-view/price-value"]') ?? visible(main, '[data-marker="item-view/item-price"]');
  const amount = priceWidget?.innerText.trim() ?? '';
  const price = priceInRubles(amount) || (currency === 'RUB' && priceInRubles(`${amount} ₽`));
  const structuredPrice = main.querySelector('meta[itemprop="price"]')?.content ?? priceWidget?.getAttribute('content');
  if (!price || (currency && currency !== 'RUB') || (structuredPrice && Number(structuredPrice) !== price)) return;
  const description = value(main, goods ? '[data-marker="item-view/item-description"], [itemprop="description"]'
    : '[data-marker="item-view/item-description"] p, [data-marker="item-view/item-description"], [itemprop="description"]');
  if (!goods && !description) return;
  const specs = value(main, '[data-marker="item-view/item-params"], [data-marker="item-view/item-params-list"], [class*="params-paramsList"]');
  const state = (goods ? specs.match(/(?:^|\n)\s*состояние(?:\s+товара)?[\s\u00a0]*[:：]?\s*([^\n,·]+)/iu)
    : specs.match(/состояние\s*[:：]?\s*([^\n,·]+)/iu))?.[1]?.trim();
  const storage = specs.match(/(?:встроенная память|объ[её]м памяти|накопитель)\s*[:：]?\s*(\d{1,4}\s*(?:гб|gb|тб|tb))/iu)?.[1];
  return { title: heading, price, state, description, storage, ...(goods && { specifications: specs }) };
}

async function readResaleTab(api, tabId, url, mode, signal, accept = result => Boolean(result)) {
  const expected = new URL(url);
  const path = expected.pathname.replace(/\/$/u, '');
  const firstSearch = (mode === 'search' || mode === 'goods-search') && !expected.searchParams.has('p');
  const deadline = Date.now() + (firstSearch ? 16000 : 6500);
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const tab = await api.tabs.get(tabId);
    if (tab.url) {
      const current = new URL(tab.url);
      if (!isAvitoUrl(current) && current.protocol !== 'about:') throw new Error('Не удалось открыть страницу Авито.');
      if (isAvitoUrl(current)) {
        const [injection] = await api.scripting.executeScript({ target: { tabId }, func: inspectResalePage,
          args: [mode, path, expected.searchParams.get('p') ?? '1'] });
        const result = injection?.result;
        if (result?.blocked) throw new Error('Авито ограничило доступ. Откройте Авито в Chrome и проверьте, загружается ли поиск.');
        if (accept(result)) return result;
      }
    }
    await delay(350, signal);
  }
  return null;
}

async function withResaleTab(api, search, signal, run) {
  signal.throwIfAborted();
  const opener = await api.tabs.getCurrent();
  signal.throwIfAborted();
  const { id } = await api.tabs.create({ url: search, active: true, openerTabId: opener?.id });
  let closed;
  function close() {
    return closed ??= api.tabs.remove(id).catch(() => {});
  }
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    return await run(id);
  } finally {
    signal.removeEventListener('abort', close);
    await close();
  }
}

async function resaleEntries(api, id, result, mode, signal) {
  const entries = [...result.entries];
  let pages = 1;
  if (URL.canParse(result.next)) {
    const next = new URL(result.next);
    if (isAvitoUrl(next) && next.searchParams.get('p') === '2') {
      signal.throwIfAborted();
      await api.tabs.update(id, { url: next.href });
      const second = await readResaleTab(api, id, next.href, mode, signal,
        value => Boolean(value && (!result.newOnly || value.newOnly)));
      if (second) { entries.push(...second.entries); pages += 1; }
    }
  }
  return { entries, pages };
}

export function resaleSearchUrl(product, versionTerm = product.version === 'RU' ? 'Ростест' : '') {
  const search = new URL(phonesPath, resaleOrigin);
  search.searchParams.set('q', [productName(product), product.storage && storageLabel(product.storage), versionTerm].filter(Boolean).join(' '));
  return search.href;
}

export async function searchAvitoGoods(api, search, { query, ...range }, signal, onOffer) {
  const lookup = goodsLookup(query);
  return withResaleTab(api, search, signal, async id => {
    const results = await readResaleTab(api, id, search, 'goods-search', signal);
    if (!results) throw new Error('SalesOn не нашёл карточки в открывшейся выдаче Авито.');
    let filtered = results.newOnly ? results : null;
    if (!filtered) {
      const filter = await readResaleTab(api, id, search, 'goods-filter-new', signal);
      if (filter?.requested || filter?.active) {
        const ids = result => result.entries.map(row => row.url).join('\n');
        const before = ids(results);
        filtered = await readResaleTab(api, id, search, 'goods-search', signal, result => Boolean(result?.newOnly
          && (result.documentStart !== results.documentStart || ids(result) !== before || filter.active)));
      }
    }
    const { entries } = await resaleEntries(api, id, filtered ?? results, 'goods-search', signal);
    const candidates = new Map();
    function add(row, confirmedNew = false) {
      const url = resaleListingUrl(row.url, true);
      if (url && !candidates.has(url) && lookup.accepts(row.title)) candidates.set(url, { ...row, url, confirmedNew });
    }
    for (const row of entries) add(row, Boolean(filtered));
    if (filtered && filtered !== results) for (const row of results.entries) add(row);
    const byPrice = (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity);
    const isLikeNew = row => !row.confirmedNew && avitoGoodsCondition(row.state, row.description) === 'Б/у · как новый';
    const ranked = [...candidates.values()].sort((a, b) => Number(b.confirmedNew) - Number(a.confirmedNew)
      || Number(Boolean(avitoGoodsCondition(b.state, b.description))) - Number(Boolean(avitoGoodsCondition(a.state, a.description))) || byPrice(a, b));
    const likeNew = filtered ? ranked.filter(isLikeNew).slice(0, 2) : [];
    const selected = [...new Set([...ranked.slice(0, 2), ...likeNew, ...ranked])].slice(0, listingLimit);
    const offers = [];
    let checked = 0;
    for (const row of selected) {
      signal.throwIfAborted();
      await api.tabs.update(id, { url: row.url });
      const card = await readResaleTab(api, id, row.url, 'goods-card', signal);
      if (!card || card.unavailable) continue;
      checked += 1;
      const state = card.state || row.state;
      const condition = avitoGoodsCondition(state, card.description) ?? (!state && row.confirmedNew ? 'Новый' : null);
      if (!condition || !lookup.matches(card.title, card.specifications) || conditionalPrice.test(`${card.title}\n${card.description}`)
          || !inGoodsPriceRange(card.price, range)) continue;
      const offer = { url: row.url, title: card.title, price: card.price, condition, place: row.place };
      offers.push(offer);
      onOffer?.(offer);
    }
    signal.throwIfAborted();
    return { offers: offers.sort((a, b) => a.price - b.price), checked, candidates: selected.length };
  });
}

export async function searchResale(api, product, signal) {
  const search = resaleSearchUrl(product);
  return withResaleTab(api, search, signal, async id => {
    const offers = [];
    const visited = new Set();
    const rejections = new Map();
    const searches = product.version === 'RU' ? [search, resaleSearchUrl(product, 'EAC')] : [search];
    let pages = 0;
    let checked = 0;
    for (const query of searches) {
      signal.throwIfAborted();
      if (query !== search) await api.tabs.update(id, { url: query });
      const results = await readResaleTab(api, id, query, 'search', signal);
      if (!results) {
        if (!pages) throw new Error('SalesOn не нашёл карточки в открывшейся выдаче Авито.');
        continue;
      }
      const page = await resaleEntries(api, id, results, 'search', signal);
      const entries = page.entries;
      pages += page.pages;
      const candidates = new Map();
      for (const row of entries) {
        const url = resaleListingUrl(row.url);
        if (!url || visited.has(url) || !matchesPhoneOffer(row.title, product) || usedState.test(row.state?.trim() ?? '')) continue;
        const sizes = configurations(row.title);
        if (product.storage && sizes.length && !sizes.some(size => size.storage === product.storage)) continue;
        const version = product.version === 'RU' && resaleVersion([row.title, row.description].filter(Boolean).join(' '));
        const rank = version === 'RU' ? 0 : version ? 2 : 1;
        const preview = normalizeDescription([row.title, row.description].filter(Boolean).join(' '));
        const sealed = seal.test(preview) && !opened.test(preview.replace(negated, ' ')) && !conditionalPrice.test(preview);
        if (!candidates.has(url)) candidates.set(url, { ...row, url, rank, sealed });
      }
      const rankingPrice = row => row.price ?? Number.MAX_SAFE_INTEGER;
      const byRelevance = (a, b) => a.rank - b.rank || Number(b.sealed) - Number(a.sealed) || rankingPrice(a) - rankingPrice(b);
      const inSearchOrder = [...candidates.values()];
      // Include the first results even when cheaper cards would fill the entire inspection limit.
      const selected = [...new Set([...inSearchOrder.slice(0, 2), ...inSearchOrder.sort(byRelevance)])]
        .slice(0, listingLimit).sort(byRelevance);
      for (const row of selected) {
        signal.throwIfAborted();
        visited.add(row.url);
        await api.tabs.update(id, { url: row.url });
        const card = await readResaleTab(api, id, row.url, 'card', signal);
        if (card) checked += 1;
        const { offer, reason } = card ? assessResaleOffer({ ...card, state: card.state || (newState.test(row.state) ? row.state : undefined),
          url: row.url, place: row.place }, product) : { reason: 'карточку не удалось прочитать' };
        if (offer) offers.push(offer);
        else rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
      }
      if (offers.length) break;
    }
    signal.throwIfAborted();
    return { offers: offers.sort((a, b) => a.price - b.price), pages, checked, candidates: visited.size,
      rejections: [...rejections].map(([reason, count]) => ({ reason, count })), checkedAt: Date.now() };
  });
}
