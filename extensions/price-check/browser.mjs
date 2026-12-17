import { defaultProduct, modelPattern, productName, storageLabel } from './catalog.mjs';
import { bestPrice, cardLink, configurations, extractGoodsOffer, extractOffer, marketplaces, marketSearchLink, matchesPhoneOffer, pickCandidates, searchLinks, versionEvidence, versionOf } from './market.mjs';
import { inspectShopPage, shopLink, shopPermission } from './shops.mjs';
import { pickGoodsCards } from './goods.mjs';

// Chrome serializes this function for execution in the marketplace tab.
export function inspectPage(mode, source, pattern, goods = false, loadMore = false) {
  const lines = document.body?.innerText.split('\n').map(line => line.trim()).filter(Boolean) ?? [];
  const heading = source === 'wb' && mode === 'card' ? document.querySelector('h1, h2[class*="productTitle"]') : document.querySelector('h1');
  const title = heading?.innerText || (source === 'ozon' && mode === 'card' ? '' : document.title);
  const url = location.href;
  const model = new RegExp(pattern, 'iu');
  const blocked = /(?:showcaptcha|captcha)/i.test(location.pathname)
    || (source === 'ozon' && /похоже, нет соединения|подтвердите, что вы не бот|^antibot|доступ запрещен/iu.test([document.title, ...lines.slice(0, 5)].join(' ')))
    || /(?:проверяем браузер|подтвердите, что вы не робот|доступ ограничен|access denied|доступ запрещён)/iu.test(lines.slice(0, 9).join(' '));
  const visible = (selector, root = document) => [...root.querySelectorAll(selector)].find(element => element.getClientRects().length);
  const ozonAddressButton = () => {
    const heading = [...document.querySelectorAll('h2, [role="heading"]')].find(element => element.getClientRects().length
      && /^доставка и возврат$/iu.test(element.innerText.trim()));
    return heading && visible('button, [role="button"]', heading.parentElement);
  };
  const ozonSellerLabels = /^(?:есть\s+(?:дешевле|быстрее)|другие\s+продавцы|у\s+других\s+продавцов)(?:\s|$)/iu;
  const ozonSellerButton = () => {
    const widget = visible('[data-widget="webBestSeller"]');
    return (widget && visible('button, [role="button"], a[href]', widget))
      ?? [...document.querySelectorAll('button, [role="button"], a[href]')].find(item =>
        item.getClientRects().length && [item.innerText, item.getAttribute('aria-label')].some(text => ozonSellerLabels.test(text?.trim() ?? '')));
  };
  const ozonSellerPanel = () => visible('#seller-list') ?? visible('[data-widget="webSellerList"]')
    ?? [...document.querySelectorAll('[data-widget="modalLayout"], [role="dialog"]')]
      .find(element => element.getClientRects().length
        && /^(?:другие предложения(?: от продавцов)?|другие продавцы|есть дешевле(?: или быстрее)?)(?=\s|$)/imu.test(element.innerText.trim()));
  const visiblePrice = /(?<!\d)(?:\d{1,3}(?:[ \u00a0\u202f\u2009\u2006]\d{3})+|\d{4,})\s*₽/u;
  if (mode === 'open-ozon-sellers') {
    if (ozonSellerPanel()) return true;
    const button = ozonSellerButton();
    button?.click();
    return Boolean(button);
  }
  if (mode === 'ozon-sellers') {
    const panel = ozonSellerPanel();
    const panelOpen = Boolean(panel);
    const sellerSelector = 'a[href^="/seller/"], a[href^="https://www.ozon.ru/seller/"]';
    const productSelector = 'a[href^="/product/"], a[href^="https://www.ozon.ru/product/"]';
    const fullPrice = new RegExp(`^${visiblePrice.source}$`, 'u');
    const sellers = new Map();
    for (const anchor of panel?.querySelectorAll(`${sellerSelector}, ${productSelector}`) ?? []) {
      if (!anchor.getClientRects().length) continue;
      const direct = anchor.matches(productSelector);
      if (direct && !sellers.has(anchor.href)) sellers.set(anchor.href, { offerUrl: anchor.href, price: null });
      for (let row = anchor.parentElement; row && row !== panel; row = row.parentElement) {
        const links = [...row.querySelectorAll(sellerSelector)];
        const seller = direct ? links[0] : anchor;
        if (links.some(link => link.pathname !== seller?.pathname)) break;
        const products = [...row.querySelectorAll(productSelector)];
        if (products.some(link => link.pathname !== products[0]?.pathname)) break;
        const customsLink = visible('a[href*="/modal/customs-duty"]', row);
        const price = [...row.querySelectorAll('span, strong, p, div')].find(element =>
          element.getClientRects().length && !customsLink?.contains(element) && fullPrice.test(element.innerText.trim()))?.innerText.trim()
          ?? row.innerText?.match(visiblePrice)?.[0];
        if (!price) continue;
        const offerUrl = direct ? anchor.href : products[0]?.href;
        const sellerUrl = seller?.href;
        const sellerName = links.map(link => link.innerText.trim().split('\n')[0]).findLast(name => name && !/^перейти в магазин$/iu.test(name));
        const key = offerUrl ?? sellerUrl;
        const amount = Number(price.replace(/\D/g, ''));
        if (amount < (sellers.get(key)?.price ?? Infinity)) {
          const duty = customsLink?.innerText.trim() || customsLink?.getAttribute('aria-label');
          const text = row.innerText;
          const customsText = /пошлин|таможенн\p{L}*\s+плат|(?:отправка|доставка) из России/iu.test(text) ? text : null;
          sellers.set(key, { sellerUrl, offerUrl, price: amount, ...(sellerName && { sellerName }),
            ...(duty && { duty }), ...(customsText && { customsText }) });
        }
        break;
      }
    }
    return { sellers: [...sellers.values()], panelOpen, blocked, url };
  }
  if (mode === 'open-description') {
    const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length && item.innerText.trim() === 'Характеристики и описание');
    button?.click();
    return Boolean(button);
  }
  const descriptionSelectors = '[itemprop="description"], [data-widget="webDescription"], [data-auto="product-description"], [class*="descriptionText"], [class*="DescriptionText"], [class*="description__text"]';
  const description = mode === 'card' || mode === 'description' ? [...document.querySelectorAll(descriptionSelectors)]
    .map(element => element.innerText?.trim()).filter(Boolean).join('\n').slice(0, 10000) : '';
  if (mode === 'description') {
    const dialog = [...document.querySelectorAll('[role="dialog"], [class*="popup"]')].find(element => element.getClientRects().length && /характеристики и описание/iu.test(element.innerText));
    const heading = lines.findLastIndex(line => /^описание$/iu.test(line));
    const fallback = heading >= 0 ? lines.slice(heading + 1, heading + 26).join('\n') : '';
    return [description, dialog?.innerText || fallback].filter(Boolean).join('\n').slice(0, 10000);
  }
  if (mode === 'card') {
    const declaredVersion = source === 'ali' ? lines.find(line => /^(?:модель:\s*)/iu.test(line) && model.test(line)
      && /\((?:китайская|российская|глобальная) версия\s*\)/iu.test(line)) : undefined;
    let wbPricing;
    let ozonDetails;
    let ozonVariants;
    let sellerInfo;
    if (source === 'ozon') {
      const specs = [...document.querySelectorAll('dt')];
      const characteristic = label => specs.find(element => label.test(element.innerText.trim()))
        ?.parentElement?.querySelector('dd')?.innerText.trim();
      const ramLabel = /^(?:объ[её]м\s+)?(?:оперативн\p{L}*\s+памят\p{L}*|озу)(?=\s|[,:(]|$)/iu;
      const storageLabel = /^(?:объ[её]м\s+)?(?:встроенн\p{L}*\s+памят\p{L}*|память устройства)(?=\s|[,:(]|$)/iu;
      const sku = location.pathname.match(/(\d+)\/?$/u)?.[1];
      const customsLink = sku && [...document.querySelectorAll('a[href*="/modal/customs-duty"]')].find(anchor => {
        if (!anchor.getClientRects().length) return false;
        const target = new URL(anchor.href);
        return target.origin === location.origin && target.pathname === '/modal/customs-duty' && target.searchParams.get('product_id') === sku;
      });
      ozonDetails = {
        destination: ozonAddressButton()?.innerText.split('\n')[0].trim(),
        version: characteristic(/^версия смартфона$/iu),
        refurbished: /^да$/iu.test(characteristic(/^восстановленный$/iu) ?? ''),
        duty: customsLink?.innerText.trim() || customsLink?.getAttribute('aria-label') || undefined,
        ram: characteristic(ramLabel),
        storage: characteristic(storageLabel),
      };
      if (goods) {
        const sale = visible('[data-widget="webSale"]');
        const prices = visible('[data-widget="webPrice"]', sale ?? document);
        const purchase = visible('[data-widget="webAddToCart"]', sale ?? document);
        if (sale) ozonDetails.hasSale = true;
        if (prices) ozonDetails.priceText = prices.innerText.trim();
        if (purchase && /^(?:добавить в корзину|в корзину|в корзине|перейти в корзину|купить сейчас)(?=\s|$)/imu.test(purchase.innerText)) {
          ozonDetails.inStock = true;
        }
      }
      const groups = [...document.querySelectorAll('[data-widget="webAspects"]')].filter(el => el.getClientRects().length);
      ozonVariants = [];
      for (const aspects of goods ? groups : groups.slice(0, 1)) for (const option of aspects.querySelectorAll('a[href*="/product/"]')) {
        if (!option.getClientRects().length || option.closest('[aria-disabled="true"]')) continue;
        const label = (option.innerText.trim() || option.title || option.getAttribute('aria-label') || option.querySelector('img')?.alt || '').trim();
        if (!label && !goods) continue;
        let ramOption = false;
        for (let group = option.parentElement; !goods && group && group !== aspects; group = group.parentElement) {
          const heading = group.innerText.trim().split('\n')[0];
          if (ramLabel.test(heading)) {
            ramOption = true;
            break;
          }
          if (storageLabel.test(heading)) break;
        }
        ozonVariants.push({ url: option.href, label, ramOption });
      }
    }
    if (source === 'wb') {
      const current = [...document.querySelectorAll('[class*="priceBlockFinalPrice"]')].find(element => element.getClientRects().length);
      const priceArea = current?.closest('[class*="priceBlockPriceGroup"]');
      const header = document.querySelector('header');
      const attributes = priceArea ? [priceArea, ...priceArea.querySelectorAll('[title], [aria-label], svg, use')]
        .flatMap(element => ['aria-label', 'title', 'class', 'href', 'xlink:href'].map(name => element.getAttribute(name))) : [];
      wbPricing = {
        current: current?.innerText,
        duty: priceArea?.querySelector('[class*="priceBlockCustomCharges"]')?.innerText,
        delivery: visible('[class*="productPageDelivery"]')?.innerText,
        labels: [priceArea?.innerText, ...attributes].filter(Boolean).join(' '),
        signedIn: /(?:^|\n)профиль(?:\n|$)/iu.test(header?.innerText ?? ''),
      };
      const shop = visible('[data-testid="product-seller-link"]');
      if (shop) sellerInfo = {
        name: shop.querySelector('[class*="sellerInfoNameDefaultText"]')?.innerText ?? shop.innerText.split('\n')[0],
        score: shop.querySelector('[class*="sellerInfoRatingText"]')?.innerText,
      };
    }
    if (source === 'market') {
      const shop = visible('[data-auto="shop-info-block"]');
      if (shop) {
        const [score, count] = visible('[data-auto="shop-info-rating"]', shop)?.innerText.trim().split('\n') ?? [];
        sellerInfo = { name: visible('[data-auto="shop-info-title"]', shop)?.innerText, score, count };
      }
    }
    if (source === 'ali') {
      const shop = visible('[data-testid="store_header"]');
      if (shop) sellerInfo = {
        name: visible('[class*="__title__"]', shop)?.innerText,
        score: shop.innerText.match(/(?:^|\n)\s*(\d{1,3}(?:[.,]\d{1,2})?)\s*%\s*рейтинг продавца(?:\s|$)/iu)?.[1],
        scale: 100,
      };
    }
    const sellerButton = source === 'ozon' && ozonSellerButton();
    const floor = sellerButton && (sellerButton.closest('[data-widget="webBestSeller"]') ?? sellerButton)
      .innerText.replace(/\s+/gu, ' ').match(visiblePrice)?.[0];
    const ozonSellerFloor = floor ? Number(floor.replace(/\D/g, '')) : undefined;
    const productReviewSelectors = {
      wb: '[data-testid="product-header-reviews"]',
      ozon: '[data-widget="webSingleProductScore"]',
      market: '[data-auto="ugc-section"] [data-auto="rating-and-review-count-text"]',
      ali: '[class*="GlowReviewsProductRating_MainSection__mainSectionWrapper"]',
    };
    const productReviews = visible(productReviewSelectors[source])?.innerText;
    const brand = goods && (source === 'wb' ? heading?.parentElement?.querySelector('a[href^="/brands/"]')?.innerText
      : source === 'ozon' ? visible('[data-widget="webBrand"] a[href*="/brand/"], [data-widget="webBrand"]')?.innerText : undefined);
    const specifications = goods ? [...document.querySelectorAll('dt')].filter(element => element.getClientRects().length)
      .map(element => `${element.innerText} ${element.nextElementSibling?.innerText ?? ''}`).join(' ').slice(0, 4000) : undefined;
    return { title, url, lines: lines.slice(0, 220), blocked, description, declaredVersion, wbPricing, ozonDetails, ozonVariants, ozonSellerFloor, sellerInfo, productReviews, brand, specifications };
  }

  const selectors = {
    wb: 'a[href*="/catalog/"][href*="detail.aspx"]', ozon: 'a[href*="/product/"]',
    market: 'a[href*="/card/"]', ali: 'a[href*="/item/"]',
  };
  const selector = selectors[source];
  const entries = [];
  const anchors = [...document.querySelectorAll(selector)];
  for (const anchor of anchors) {
    const article = source === 'wb' ? anchor.closest('article, [data-nm-id]') : null;
    const fields = goods && article ? [...article.querySelectorAll('[class*="product-card__brand"], [class*="product-card__name"], h2')]
      .map(element => element.innerText).filter(Boolean) : [];
    const text = [anchor.innerText, anchor.getAttribute('aria-label'), anchor.querySelector('img')?.alt, anchor.title, ...fields].filter(Boolean).join(' ').trim();
    if (!model.test(text) && !(goods && source === 'ozon')) continue;
    let node = article ?? anchor;
    let cost = '';
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      const links = [...node.querySelectorAll(selector)];
      if (new Set(links.map(link => new URL(link.href).pathname)).size > 1) break;
      cost = `${node.innerText ?? ''} ${[...node.querySelectorAll('[aria-label^="Цена"]')].map(el => el.getAttribute('aria-label')).join(' ')}`;
      if (/\d\s*₽/.test(cost)) break;
    }
    const raw = cost.match(/(?:[1-9]\d{0,2}(?:[ \u00a0\u202f\u2009\u2006]\d{3})+|[1-9]\d{3,5})\s*₽/u)?.[0];
    let condition = null;
    if (source === 'wb') {
      const labels = [[/[сc]\s+wb\s+кошельком/iu.test(cost), 'WB Кошелёк'], [/[сc]\s+wb\s+клубом/iu.test(cost), 'WB Клуб']];
      condition = labels.filter(([shown]) => shown).map(([, label]) => label).join(' + ') || null;
    }
    entries.push({ title: text, price: raw ? Number(raw.replace(/\D/g, '')) : null, url: anchor.href, condition });
  }
  let next;
  if (goods && (source === 'wb' || source === 'ozon')) {
    const current = new URL(url);
    const page = Number(current.searchParams.get('page') ?? 1);
    const searchParam = source === 'wb' ? 'search' : 'text';
    const sortParam = source === 'wb' ? 'sort' : 'sorting';
    next = [...document.querySelectorAll('a[href*="page="]')].find(anchor => {
      if (!anchor.getClientRects().length) return false;
      const target = new URL(anchor.href);
      return target.origin === current.origin && target.pathname === current.pathname
        && target.searchParams.get(searchParam) === current.searchParams.get(searchParam)
        && target.searchParams.get(sortParam) === current.searchParams.get(sortParam)
        && target.searchParams.get('page') === String(page + 1);
    })?.href;
  }
  if (goods && source === 'ozon' && !blocked && anchors.length) {
    const last = anchors.findLast(a => a.getClientRects().length);
    if (loadMore) last?.scrollIntoView({ block: 'start' });
    return { entries, url, blocked, next, canScroll: Boolean(last) };
  }
  return { entries, url, blocked, next };
}

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', stop, { once: true });
  });
}

function matchesOzonSearch(actualUrl, expected) {
  if (!URL.canParse(actualUrl)) return false;
  const actual = new URL(actualUrl);
  return actual.origin === expected.origin && /^\/(?:search\/?$|category\/)/u.test(actual.pathname)
    && actual.searchParams.get('text')?.toLowerCase() === expected.searchParams.get('text')?.toLowerCase()
    && actual.searchParams.get('sorting') === expected.searchParams.get('sorting')
    && (actual.searchParams.get('page') ?? '1') === (expected.searchParams.get('page') ?? '1');
}

async function readTab(tabId, mode, source, pattern, signal, expected, goods = false) {
  const sellerList = mode === 'ozon-sellers';
  const expectedSearch = mode === 'search' && expected ? new URL(expected) : null;
  const started = Date.now();
  const deadline = started + (sellerList ? 6500 : 12000);
  let nextSellerClick = Date.now() + 1100;
  let sellerRetries = 0;
  let latest;
  let previous;
  let failure = 'Тайм-аут загрузки';
  let actualUrl;
  const collectSearch = goods && source.id === 'ozon' && mode === 'search';
  const seen = new Map();
  let scrolls = 0;
  let lastScroll = 0;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const tab = await chrome.tabs.get(tabId);
      signal?.throwIfAborted();
      actualUrl = tab.url;
      const host = tab.url && new URL(tab.url).hostname;
      const inspectLoading = goods && source.id === 'ali' && Date.now() - started >= 1800;
      if ((sellerList || inspectLoading || tab.status === 'complete') && !tab.pendingUrl && (host === source.host || (source.id === 'wb' && host === 'wildberries.ru'))) {
        const loadMore = collectSearch && latest?.canScroll && !latest.next && scrolls < 3
          && Date.now() - lastScroll >= 1050 && seen.size < 80;
        const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: inspectPage, args: [mode, source.id, pattern, goods, Boolean(loadMore)] });
        signal?.throwIfAborted();
        const result = injection?.result;
        if (!result) throw new Error('Empty DOM result');
        actualUrl = result.url ?? tab.url;
        if (result.blocked) return { ...result, failure: 'Доступ ограничен' };
        const item = expected && !expectedSearch && cardLink(result?.url ?? (sellerList ? tab.url : undefined));
        const wrongPage = expectedSearch ? !matchesOzonSearch(result?.url ?? tab.url, expectedSearch)
          : expected && (!item || item.source.id !== expected.source.id || offerId(item) !== offerId(expected));
        if (wrongPage) {
          latest = undefined;
          failure = expectedSearch ? 'Не совпадает выдача' : 'Не совпадает артикул';
          previous = undefined;
          await delay(550, signal);
          continue;
        }
        if (mode === 'card' && source.id === 'ozon' && !result?.title) {
          latest = undefined;
          failure = 'Тайм-аут ожидания заголовка';
          previous = undefined;
          await delay(550, signal);
          continue;
        }
        latest = result;
        if (collectSearch && result.canScroll) {
          for (const entry of result.entries) {
            const key = new URL(entry.url).pathname + '|' + entry.title;
            seen.set(key, entry);
          }
          latest = { ...result, entries: [...seen.values()] };
          if (loadMore) {
            scrolls += 1;
            lastScroll = Date.now();
            previous = undefined;
          }
        }
        failure = 'Тайм-аут ожидания данных';
        const sellers = latest?.sellers;
        if (sellerList && !latest?.panelOpen && !sellers?.length && sellerRetries < 2 && Date.now() >= nextSellerClick) {
          sellerRetries += 1;
          nextSellerClick = Date.now() + 1400;
          await chrome.scripting.executeScript({ target: { tabId }, func: inspectPage, args: ['open-ozon-sellers', source.id, pattern] });
        }
        const signature = sellerList ? sellers?.some(seller => seller.price > 0 || (goods && seller.offerUrl)) && JSON.stringify(sellers) :
          mode === 'search' ? latest?.entries?.map(entry => goods ? `${entry.url}|${entry.title}|${entry.price ?? ''}` : entry.url).join() : latest?.lines
            ?.filter(line => /₽|корзин|купить сейчас|нет в налич|нет в продаж|комплект/i.test(line)).join();
        const observation = (signature || latest?.ozonDetails?.priceText) && (mode === 'card' && source.id === 'ozon'
          ? JSON.stringify([latest.title, signature, latest.ozonDetails, latest.ozonVariants, latest.ozonSellerFloor]) : signature);
        const waitingForDuty = mode === 'card' && source.id === 'ozon' && Date.now() - started < 1600
          && !latest?.ozonDetails?.duty && !latest?.lines?.some(line => /(?:пошлин|таможенн\p{L}*\s+плат)/iu.test(line));
        const waitingForSearch = collectSearch && lastScroll && Date.now() - lastScroll < 1050;
        const waitingForSale = goods && mode === 'card' && source.id === 'ozon' && latest.ozonDetails
          && (!latest.ozonDetails.priceText || !latest.ozonDetails.inStock) && Date.now() - started < 4500;
        if (observation && previous === observation && !waitingForDuty && !waitingForSearch && !waitingForSale) return latest;
        if (mode === 'card' && !(goods && source.id === 'ozon')
            && latest?.lines?.some(line => /нет в наличии|нет в продаже|товар закончился/i.test(line))) return latest;
        previous = observation;
      }
    } catch (error) {
      signal?.throwIfAborted();
      failure = 'Ошибка чтения DOM';
      previous = undefined;
      if (goods && source.id === 'ozon') latest = undefined;
      if (/no tab with id|invalid tab id/i.test(error.message)) throw error;
    }
    await delay(550, signal);
  }
  return sellerList && !latest?.sellers?.some(seller => seller.price > 0 || (goods && seller.offerUrl))
    ? { ...latest, blocked: true, retryable: true, failure, url: actualUrl } : latest ?? { blocked: true, failure, url: actualUrl };
}

function offerId(link) {
  const path = new URL(link.url).pathname;
  return link.source.id === 'ozon' ? path.match(/(\d+)\/?$/u)[1] : path;
}

function ozonSlug(link) {
  return new URL(link.url).pathname.split('/')[2].replace(/-?\d+$/u, '').replaceAll('-', ' ');
}

function ozonListings(entries, lookup) {
  const grouped = new Map();
  for (const { url, title, price } of entries) {
    const link = cardLink(url);
    if (link?.source.id !== 'ozon') continue;
    const sku = offerId(link);
    if (!grouped.has(sku)) grouped.set(sku, { url, slug: ozonSlug(link), names: new Set(), price: null });
    const item = grouped.get(sku);
    if (title?.trim()) item.names.add(title.trim());
    if (price > 0 && (item.price === null || price < item.price)) item.price = price;
  }
  return [...grouped.values()].map(({ url, slug, names, price }) => {
    const rawTitle = [...names].sort((a, b) => b.length - a.length).join(' ');
    const title = lookup.candidateTitle(rawTitle, slug);
    return { title, rawTitle, price, url };
  });
}

export async function scanMarket(source, city, exact, progress, product = defaultProduct, signal, onCard, lookup, minimumPrice = 0) {
  const ozonGoods = Boolean(lookup) && source.id === 'ozon';
  const trace = ozonGoods ? [] : undefined;
  const describe = url => {
    const link = cardLink(url);
    return link?.source.id === 'ozon' ? { sku: offerId(link), url: link.url } : {};
  };
  const directUrl = lookup?.directUrl;
  const searches = directUrl ? [] : lookup ? [marketSearchLink(source, city, lookup.query, false)] : searchLinks(source, city, product);
  const searchUrl = searches[0] ?? directUrl;
  if (!directUrl && lookup && ['wb', 'ozon'].includes(source.id)) {
    const cheapest = new URL(marketSearchLink(source, city, lookup.query));
    if (source.id === 'ozon') cheapest.searchParams.set('sorting', 'price');
    searches.push(cheapest.href);
  }
  const pattern = lookup?.pattern ?? modelPattern(product);
  let tabId;
  let closing;
  function closeTab() {
    if (tabId !== undefined && !closing) closing = chrome.tabs.remove(tabId).catch(() => {});
    return closing;
  }
  signal?.addEventListener('abort', closeTab, { once: true });
  const captures = [];
  const issues = [];
  let attempted = 0;
  try {
    const entries = [];
    const limit = source.id === 'wb' ? 16 : 10;
    for (const [index, url] of searches.entries()) {
      signal?.throwIfAborted();
      if (tabId === undefined) tabId = (await chrome.tabs.create({ url, active: false })).id;
      else await chrome.tabs.update(tabId, { url });
      signal?.throwIfAborted();
      progress(source.name, `поиск ${index + 1} из ${searches.length}`);
      const result = await readTab(tabId, 'search', source, pattern, signal, ozonGoods ? url : undefined, Boolean(lookup));
      const stage = index ? 'Выдача по цене' : 'Обычная выдача';
      const links = result.blocked ? [] : result.entries ?? [];
      const found = ozonGoods ? ozonListings(links, lookup) : links;
      trace?.push({ stage, page: index || 1, count: found.length, reason: result.failure });
      if (result.blocked) issues.push({ stage: lookup ? stage + ' · ' + result.failure : 'Поиск по магазину', url });
      if (ozonGoods && index === 0 && !result.blocked && result.url && new URL(result.url).pathname.startsWith('/category/')) {
        const cheapest = new URL(result.url);
        cheapest.searchParams.set('sorting', 'price');
        searches[1] = cheapest.href;
      }
      entries.push(...(lookup && index > 0 ? found.map(entry => ({ ...entry, fromPriceSort: true })) : found));
      if (lookup && index === 1 && result.next && !searches.includes(result.next)
          && new Set(found.filter(entry => lookup.accepts(entry.title)).map(entry => entry.url)).size < limit) searches.push(result.next);
    }
    const searchesBlocked = searches.length > 0 && issues.length === searches.length;
    const ozonSearchHrefs = new Map();
    const ranked = directUrl ? [directUrl] : lookup ? pickGoodsCards(entries, lookup, url => {
      const link = cardLink(url);
      if (link?.source.id !== source.id) return null;
      if (source.id !== 'ozon') return link.url;
      const id = offerId(link);
      if (!ozonSearchHrefs.has(id)) ozonSearchHrefs.set(id, url);
      return id;
    }, ozonGoods ? Infinity : limit).map(url => ozonSearchHrefs.get(url) ?? url) : pickCandidates(entries, exact, limit, product, minimumPrice);
    const selected = ozonGoods ? ranked.slice(0, limit) : ranked;
    if (ozonGoods) {
      const ranks = new Map(ranked.map((url, i) => [describe(url).sku, i + 1]));
      for (const { url, title, rawTitle, price, fromPriceSort } of entries) {
        const item = describe(url);
        const accepted = lookup.accepts(title);
        const rank = ranks.get(item.sku);
        trace.push({ stage: fromPriceSort ? 'По цене' : 'По названию', ...item, title: rawTitle.slice(0, 180),
          viaUrl: title !== rawTitle, price, accepted, rank,
          reason: !accepted ? 'Фильтр названия' : !rank ? 'Ссылка не распознана' : rank > limit ? 'За пределами отбора' : undefined });
      }
    }
    const hintsByUrl = new Map();
    if (source.id === 'wb') {
      for (const { url, price, condition } of entries) {
        const key = cardLink(url)?.url;
        if (!key || !condition || price === null) continue;
        if (!hintsByUrl.has(key)) hintsByUrl.set(key, []);
        hintsByUrl.get(key).push({ price, condition });
      }
    }
    const checkedOzonIds = new Set();
    const failedGoods = new Map();
    const attempts = new Map();
    function recordFailure(id, url, reason) {
      const issue = { stage: 'Карточка · ' + reason, url };
      failedGoods.set(id, issue);
      if (reason === 'Доступ ограничен' || attempts.get(id) >= 2) checkedOzonIds.add(id);
    }
    const ozonVariants = new Map();
    const goodsVariantGroups = [];
    const goodsSellerPanels = [];
    let bestGoodsPrice = Infinity;
    function queueOzonVariants(capture) {
      for (const { url, label, ramOption } of capture.ozonVariants ?? []) {
        const sizes = configurations(label);
        const matchingPair = sizes.some(size => size.ram && (!product.storage || size.storage === product.storage));
        if (!matchingPair && !(ramOption && /^\d{1,2}(?:\s*(?:гб|gb))?$/iu.test(label))) continue;
        const link = cardLink(url);
        if (link?.source.id === 'ozon') ozonVariants.set(offerId(link), link.url);
      }
    }
    function queueGoodsVariants(variants = [], parent) {
      const group = new Map();
      for (const { url } of variants) {
        const link = cardLink(url);
        if (link?.source.id !== 'ozon') continue;
        const id = offerId(link);
        const slug = ozonSlug(link);
        const priority = lookup.variantPriority(slug);
        trace.push({ stage: 'Вариант', parent, ...describe(url), priority, reason: priority < 0 ? 'Другая модель' : undefined });
        if (priority >= 0 && !group.has(id)) group.set(id, { id, url, priority });
      }
      if (group.size) goodsVariantGroups.push([...group.values()]);
    }
    function nextGoodsVariants() {
      const ranked = goodsVariantGroups.flatMap(group => group.filter(({ id }) => !checkedOzonIds.has(id))
        .sort((left, right) => right.priority - left.priority).map((variant, position) => ({ ...variant, position })));
      ranked.sort((left, right) => right.priority - left.priority || left.position - right.position);
      const unique = new Map();
      for (const { id, url } of ranked) if (!unique.has(id)) unique.set(id, url);
      return [...unique];
    }
    function hasCheaperOzonSellers(capture) {
      const floor = capture.ozonSellerFloor;
      if (!Number.isSafeInteger(floor) || floor <= 0) return false;
      const offer = extractOffer(capture, city, product);
      return Boolean(offer && floor < bestPrice(offer).price);
    }
    function cheaperGoodsSellers(capture) {
      return capture.ozonSellerFloor > 0 && capture.ozonSellerFloor < bestGoodsPrice;
    }
    async function readOzonSellers(initial, hasCheaper = hasCheaperOzonSellers) {
      const target = { tabId };
      const open = () => chrome.scripting.executeScript({ target, func: inspectPage, args: ['open-ozon-sellers', source.id, pattern] });
      await open();
      const list = await readTab(tabId, 'ozon-sellers', source, pattern, signal, initial, Boolean(lookup));
      if (!list.retryable) return list;
      progress(source.name, 'повторно открываю список других продавцов');
      signal?.throwIfAborted();
      await chrome.tabs.update(tabId, { url: initial.url });
      const restored = await readTab(tabId, 'card', source, pattern, signal, initial, Boolean(lookup));
      if (restored.blocked) return restored;
      if (!hasCheaper(restored)) return {};
      await open();
      return readTab(tabId, 'ozon-sellers', source, pattern, signal, initial, Boolean(lookup));
    }
    async function checkCard(url, status, discoverVariants = false) {
      signal?.throwIfAborted();
      const initial = cardLink(url);
      if (!initial || initial.source.id !== source.id) return;
      if (source.id === 'ozon') {
        const id = offerId(initial);
        if (checkedOzonIds.has(id)) return;
        if (ozonGoods) attempts.set(id, (attempts.get(id) ?? 0) + 1);
        else checkedOzonIds.add(id);
      }
      attempted += 1;
      progress(source.name, status);
      signal?.throwIfAborted();
      if (tabId === undefined) tabId = (await chrome.tabs.create({ url, active: false })).id;
      else await chrome.tabs.update(tabId, { url });
      const result = await readTab(tabId, 'card', source, pattern, signal, initial, Boolean(lookup));
      const attempt = { stage: status, requested: describe(url).sku, ...describe(result.url), title: result.title };
      trace?.push(attempt);
      if (result.blocked) {
        attempt.reason = result.failure;
        if (ozonGoods) recordFailure(attempt.requested, url, result.failure);
        else issues.push({ stage: lookup ? 'Карточка · ' + result.failure : 'Карточка товара', url });
        return;
      }
      if (!lookup && !matchesPhoneOffer(result.title, product)) return;
      const final = cardLink(result.url);
      if (final?.source.id === source.id && offerId(final) === offerId(initial)) {
        if (!lookup && source.id === 'wb' && !versionOf(versionEvidence(result.description))) {
          try {
            const target = { tabId };
            const [opened] = await chrome.scripting.executeScript({ target, func: inspectPage, args: ['open-description', source.id, pattern] });
            if (opened?.result === true) {
              await delay(350, signal);
              const [details] = await chrome.scripting.executeScript({ target, func: inspectPage, args: ['description', source.id, pattern] });
              if (typeof details?.result === 'string') result.description = [result.description, details.result].filter(Boolean).join('\n');
            }
          } catch { signal?.throwIfAborted(); }
        }
        // Keep the offer selector if the page canonicalizes a Market link after rendering.
        const capture = { ...result, url: source.id === 'market' ? initial.url : final.url, searchPrices: hintsByUrl.get(initial.url) };
        const expandSellers = !lookup && source.id === 'ozon';
        if (lookup && source.id === 'ozon') {
          const offer = extractGoodsOffer(capture, city, lookup, attempt);
          Object.assign(attempt, { priceText: capture.ozonDetails?.priceText?.slice(0, 200), price: offer?.price, best: offer?.best.price,
            condition: offer?.best.condition, sellerFloor: capture.ozonSellerFloor });
          const matches = lookup.matches([capture.title, capture.brand].filter(Boolean).join(' '), capture.specifications);
          if (offer || !matches) {
            checkedOzonIds.add(attempt.sku);
            failedGoods.delete(attempt.sku);
          } else recordFailure(attempt.sku, url, attempt.reason);
          if (offer) bestGoodsPrice = Math.min(bestGoodsPrice, offer.best.price);
          if (matches) {
            if (!directUrl) queueGoodsVariants(capture.ozonVariants, attempt.sku);
            if (!directUrl && cheaperGoodsSellers(capture)) goodsSellerPanels.push(capture);
          }
        } else if (discoverVariants && source.id === 'ozon') {
          queueOzonVariants(capture);
        }
        if (expandSellers) capture.ozonSellerOffers = [];
        if (expandSellers && hasCheaperOzonSellers(capture)) {
          try {
            signal?.throwIfAborted();
            const { sellers = [], blocked: alternativesBlocked, panelOpen, retryable } = await readOzonSellers(initial);
            capture.ozonSellerOffers = sellers;
            if (alternativesBlocked) {
              const stage = retryable ? panelOpen ? 'Список продавцов открылся без предложений' : 'Список других продавцов не открылся'
                : 'Доступ к списку других продавцов ограничен';
              issues.push({ stage, url });
            }
          } catch {
            signal?.throwIfAborted();
            issues.push({ stage: 'Список других продавцов', url });
          }
        }
        signal?.throwIfAborted();
        captures.push(capture);
        onCard?.(capture);
      } else {
        issues.push({ stage: 'Не удалось сверить артикул карточки', url });
      }
    }
    for (const [index, url] of selected.entries()) {
      if (searchesBlocked && !exact.includes(url)) break;
      await checkCard(url, `карточка ${index + 1} из ${selected.length}`, !directUrl);
    }
    let variantCount = 0;
    const variantLimit = 16;
    async function drainVariants() {
      while (variantCount < variantLimit) {
        const pending = nextGoodsVariants();
        if (!pending.length) break;
        const total = Math.min(variantLimit, variantCount + pending.length);
        await checkCard(pending[0][1], 'вариант товара ' + (++variantCount) + ' из ' + total);
      }
    }
    await drainVariants();
    const variants = [...ozonVariants].filter(([id]) => !checkedOzonIds.has(id)).slice(0, 4);
    for (const [index, [, url]] of variants.entries()) {
      await checkCard(url, `${lookup ? 'вариант товара' : 'вариант памяти'} ${index + 1} из ${variants.length}`);
    }
    if (goodsSellerPanels.length) {
      const alternatives = new Map();
      const panels = goodsSellerPanels.filter(cheaperGoodsSellers)
        .sort((left, right) => left.ozonSellerFloor - right.ozonSellerFloor).slice(0, 3);
      for (const [index, capture] of panels.entries()) {
        signal?.throwIfAborted();
        progress(source.name, `другие продавцы ${index + 1} из ${panels.length}`);
        const initial = cardLink(capture.url);
        await chrome.tabs.update(tabId, { url: initial.url });
        const current = await readTab(tabId, 'card', source, pattern, signal, initial, true);
        const panel = { stage: 'Список других продавцов', sku: offerId(initial) };
        trace.push(panel);
        if (current.blocked) {
          panel.reason = current.failure;
          issues.push({ stage: panel.stage + ' · ' + panel.reason, url: initial.url });
          continue;
        }
        if (!cheaperGoodsSellers(current)) {
          panel.reason = 'Минимум изменился';
          continue;
        }
        let list;
        try {
          list = await readOzonSellers(initial, cheaperGoodsSellers);
        } catch {
          signal?.throwIfAborted();
          list = { blocked: true, failure: 'Ошибка чтения DOM' };
        }
        const { sellers = [], blocked } = list;
        panel.count = sellers.length;
        if (blocked) {
          panel.reason = list.failure;
          issues.push({ stage: panel.stage + ' · ' + list.failure, url: initial.url });
          continue;
        }
        for (const seller of sellers) {
          trace.push({ stage: 'Продавец', parent: describe(initial.url).sku, ...describe(seller.offerUrl), price: seller.price });
          const link = cardLink(seller.offerUrl);
          if (link?.source.id !== 'ozon') continue;
          const id = offerId(link);
          const price = seller.price ?? Infinity;
          if (checkedOzonIds.has(id)) continue;
          if (!alternatives.has(id) || price < alternatives.get(id).price) alternatives.set(id, { url: seller.offerUrl, price });
        }
      }
      const cheapest = [...alternatives.values()].sort((left, right) => left.price - right.price).slice(0, 3);
      for (const [index, { url }] of cheapest.entries()) await checkCard(url, `предложение продавца ${index + 1} из ${cheapest.length}`);
    }
    await drainVariants();
    for (const [sku] of nextGoodsVariants()) trace.push({ stage: 'Вариант', sku, reason: 'Лимит вариантов' });
    issues.push(...failedGoods.values());
    return { source: source.name, captures, attempted, blocked: issues.length, issues, trace, searchUrl };
  } catch (error) {
    signal?.throwIfAborted();
    return { source: source.name, captures, attempted, blocked: issues.length, issues, trace, error: error.message, searchUrl };
  } finally {
    signal?.removeEventListener('abort', closeTab);
    await closeTab();
  }
}

async function readShopTab(tabId, shop, mode, pattern, city, signal) {
  const deadline = Date.now() + 12000;
  let latest;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && shopLink(tab.url, shop) && tab.url) {
      const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: inspectShopPage, args: [mode, pattern, city] });
      latest = { ...injection?.result, url: tab.url };
      if (latest.template || latest.entries?.length || latest.price) return latest;
    }
    await delay(550, signal);
  }
  return latest ?? {};
}

export async function scanShop(shop, city, product, progress, signal, onCard, exact = [], lookup) {
  const scan = { source: shop.name, captures: [], attempted: 0, issues: [], searchUrl: shop.site };
  let tabId;
  let closing;
  function close() {
    if (tabId !== undefined && !closing) closing = chrome.tabs.remove(tabId).catch(() => {});
    return closing;
  }
  signal?.addEventListener('abort', close, { once: true });
  try {
    signal?.throwIfAborted();
    if (!await chrome.permissions.contains({ origins: [shopPermission(shop)] })) throw new Error('Нет разрешения Chrome для магазина.');
    const pattern = lookup?.pattern ?? modelPattern(product);
    const query = lookup?.query ?? [productName(product), product.storage && storageLabel(product.storage)].filter(Boolean).join(' ');
    const address = template => shopLink(template.replaceAll('{query}', encodeURIComponent(query)), shop);
    async function navigate(url) {
      signal?.throwIfAborted();
      if (tabId === undefined) tabId = (await chrome.tabs.create({ url, active: false })).id;
      else await chrome.tabs.update(tabId, { url });
    }
    async function checkCard(url, detail, pinned = false) {
      scan.attempted += 1;
      progress(shop.name, detail);
      await navigate(url);
      const item = await readShopTab(tabId, shop, 'card', pattern, city, signal);
      signal?.throwIfAborted();
      if (!item.price || !shopLink(item.url, shop) || (pinned && shopLink(item.url, shop) !== url)) {
        if (pinned || !item.url) scan.issues.push({ stage: pinned ? 'Закреплённая карточка' : 'Карточка товара', url });
        return;
      }
      if (!lookup && !matchesPhoneOffer(item.title, product)) return;
      const lines = [item.region ? city : '', item.title, item.memory ? `Встроенная память: ${item.memory}` : '',
        item.version ? `Региональная версия: ${item.version}` : '', `${item.price} ₽`, 'В наличии'].filter(Boolean);
      const capture = { title: item.title, lines, url: item.url, shop, description: item.description, brand: item.brand, specifications: item.specifications };
      scan.captures.push(capture);
      onCard?.(capture);
    }
    for (const [index, url] of exact.entries()) await checkCard(url, `закреплённая карточка ${index + 1} из ${exact.length}`, true);
    let searchUrl = shop.template && address(shop.template);
    await navigate(searchUrl || shop.site);
    if (!searchUrl) {
      progress(shop.name, 'ищу форму поиска');
      const { template } = await readShopTab(tabId, shop, 'form', pattern, city, signal);
      if (!template || !(searchUrl = address(template))) throw new Error('Укажите адрес поиска с {query}.');
      await navigate(searchUrl);
    }
    scan.searchUrl = searchUrl;
    progress(shop.name, 'поиск');
    const { entries = [], url: finalSearch } = await readShopTab(tabId, shop, 'search', pattern, city, signal);
    if (!finalSearch) scan.issues.push({ stage: 'Поиск по магазину', url: searchUrl });
    const eligibleLink = value => {
      const url = shopLink(value, shop);
      return url && url !== searchUrl && !exact.includes(url) ? url : null;
    };
    const urls = lookup ? pickGoodsCards(entries, lookup, eligibleLink, 10)
      : [...new Set(entries.filter(item => matchesPhoneOffer(item.title, product)).map(item => eligibleLink(item.url)).filter(Boolean))].slice(0, 10);
    for (const [index, url] of urls.entries()) await checkCard(url, `карточка ${index + 1} из ${urls.length}`);
  } catch (error) {
    signal?.throwIfAborted();
    scan.error = error.message;
  } finally {
    signal?.removeEventListener('abort', close);
    await close();
  }
  return { ...scan, blocked: scan.issues.length };
}

export async function scanPrices(city, product, progress = () => {}, signal, onCard, shops = [], pins = [], disabled = new Set(), lookup, minimumPrice = 0) {
  signal?.throwIfAborted();
  const requests = [
    ...marketplaces.filter(source => !disabled.has(source.id))
      .map(source => scanMarket(source, city, pins.filter(url => cardLink(url)?.source.id === source.id), progress, product, signal, onCard, lookup, minimumPrice)),
    ...shops.filter(shop => !disabled.has(shop.id))
      .map(shop => scanShop(shop, city, product, progress, signal, onCard, pins.filter(url => shopLink(url, shop) === url), lookup)),
  ];
  const settled = await Promise.allSettled(requests.map(async request => {
    const scan = await request;
    signal?.throwIfAborted();
    const state = scan.error ? 'ошибка проверки' : scan.blocked ? `готово · недоступно страниц: ${scan.blocked}` : 'готово';
    progress(scan.source, state);
    return { ...scan, checkedAt: Date.now() };
  }));
  signal?.throwIfAborted();
  return settled.map(scan => {
    if (scan.status === 'rejected') throw scan.reason;
    return scan.value;
  });
}
