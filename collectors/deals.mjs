import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const sources = [
  { name: 'Яндекс Маркет', origin: 'https://market.yandex.ru', search: '/search', term: 'text', card: /^\/card\/(?:[^/]+\/)?\d+\/?$/ },
  { name: 'Wildberries', origin: 'https://www.wildberries.ru', search: '/catalog/0/search.aspx', term: 'search', card: /^\/catalog\/\d+\/detail\.aspx$/ },
  { name: 'Ozon', origin: 'https://www.ozon.ru', search: '/search/', term: 'text', card: /^\/product\/(?:[^/]*-)?\d+\/?$/ },
  { name: 'AliExpress', origin: 'https://aliexpress.ru', search: '/wholesale', term: 'SearchText', card: /^\/item\/\d+\.html$/ },
];

function cardUrl(source, value) {
  try {
    const url = new URL(value, source.origin);
    if (url.origin !== source.origin || url.username || url.password || !source.card.test(url.pathname)) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

export async function checkSources(query, city, fetchPage = fetch) {
  return Promise.all(sources.map(async source => {
    const url = new URL(source.search, source.origin);
    url.searchParams.set(source.term, query);
    const result = { source: source.name, searchUrl: url.href, httpStatus: null, candidates: [] };
    try {
      const signal = AbortSignal.timeout(12000);
      let next = url;
      for (let hop = 0; hop < 4; hop += 1) {
        const response = await fetchPage(next, { redirect: 'manual', signal });
        result.httpStatus = response.status;
        if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
          const location = new URL(response.headers.get('location'), next);
          await response.body?.cancel();
          if (/captcha/i.test(location.pathname)) return { ...result, status: 'captcha' };
          if (location.origin !== url.origin || location.username || location.password) {
            return { ...result, status: 'redirect_to_another_origin' };
          }
          next = location;
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          return { ...result, status: 'http_error' };
        }
        const html = await response.text();
        if (/<title[^>]*>[^<]*(?:вы не робот|captcha|access denied)/i.test(html)) return { ...result, status: 'captcha' };
        const links = html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi);
        const cards = [...links].map(([, href]) => cardUrl(source, href)).filter(Boolean);
        result.candidates = [...new Set(cards)].slice(0, 20);
        return { ...result, status: result.candidates.length ? 'candidate_links' : 'no_card_links' };
      }
      return { ...result, status: 'redirect_limit' };
    } catch (error) {
      return { ...result, status: 'request_error', error: error.cause?.code || error.name };
    }
  }));
}

const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

function money(value, field) {
  if (value == null) return null;
  if (typeof value !== 'number' || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) {
    throw new Error(`${field}: нужна неотрицательная сумма в рублях с точностью до копеек`);
  }
  const minor = Math.round(value * 100);
  if (!Number.isSafeInteger(minor)) throw new Error(`${field}: сумма слишком велика`);
  return minor;
}

function dutyFor(offer) {
  const shown = money(offer.customsRub, 'customsRub');
  if (shown !== null) return { amount: shown, estimated: offer.customsEstimated === true };
  if (offer.dispatch === 'domestic' || offer.customsIncluded === true) return { amount: 0, estimated: false };
  const parcel = offer.personalParcel;
  if (offer.dispatch !== 'international' || !parcel) return { amount: null, estimated: false };

  const value = money(parcel.declaredRub, 'personalParcel.declaredRub');
  const rate = money(parcel.euroRub, 'personalParcel.euroRub');
  const weight = parcel.weightKg;
  if (value === null || !rate || typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
    throw new Error('Для оценки пошлины нужны таможенная стоимость, курс евро и вес посылки');
  }
  return {
    amount: Math.round(Math.max(0, (value - 200 * rate) * 0.15, (weight - 31) * 2 * rate)),
    estimated: true,
  };
}

export function compareOffers(offers, { model, variant, city, targetRub }) {
  if (!Array.isArray(offers)) throw new Error('Файл предложений должен содержать массив offers');
  const target = money(targetRub, 'target');
  const comparable = [];
  const candidates = [];
  for (const offer of offers) {
    if (normalize(offer.model) !== normalize(model) || normalize(offer.variant) !== normalize(variant)) continue;
    const source = sources.find(item => item.name === offer.source);
    if (!source || typeof offer.url !== 'string' || !cardUrl(source, offer.url)) {
      throw new Error(`Неверная площадка или ссылка на карточку: ${offer.source}`);
    }
    const price = money(offer.priceRub, 'priceRub');
    const shipping = money(offer.shippingRub, 'shippingRub');
    const fees = money(offer.feesRub, 'feesRub');
    const duty = dutyFor(offer);
    const estimates = offer.priceVerified !== true || duty.estimated;
    const missing = [];
    if (!price) missing.push('цена товара');
    if (shipping === null) missing.push('доставка');
    if (fees === null) missing.push('прочие обязательные сборы');
    if (duty.amount === null) missing.push('таможня');
    if (normalize(offer.city) !== normalize(city)) missing.push('условия для выбранного города');
    if (offer.inStock !== true) missing.push('наличие');
    if (offer.paymentCondition && offer.paymentEligible !== true) missing.push('доступность способа оплаты');
    const subtotal = price ? (price + (shipping ?? 0) + (fees ?? 0) + (duty.amount ?? 0)) / 100 : null;
    const row = {
      source: offer.source, url: offer.url, seller: offer.seller ?? null, city: offer.city ?? null,
      observedAt: offer.observedAt ?? null, priceKind: offer.priceKind ?? null,
      paymentCondition: offer.paymentCondition ?? null, estimated: estimates,
      priceRub: price === null ? null : price / 100, shippingRub: shipping === null ? null : shipping / 100,
      customsRub: duty.amount === null ? null : duty.amount / 100, feesRub: fees === null ? null : fees / 100,
      knownSubtotalRub: subtotal, totalRub: missing.length ? null : subtotal, missing,
    };
    if (!estimates && row.totalRub !== null) {
      if (target !== null) row.meetsTarget = Math.round(row.totalRub * 100) <= target;
      comparable.push(row);
    } else {
      candidates.push(row);
    }
  }
  comparable.sort((a, b) => a.totalRub - b.totalRub);
  return { comparable, candidates };
}

async function main() {
  const { values } = parseArgs({
    options: {
      query: { type: 'string', default: '' },
      model: { type: 'string', default: '' },
      variant: { type: 'string', default: '' },
      city: { type: 'string', default: '' },
      offers: { type: 'string' },
      target: { type: 'string' },
      offline: { type: 'boolean' },
    },
  });
  const { query, model, variant, city, target, offline } = values;
  if (![query, model, variant, city].every(value => value.trim())) throw new Error('Запрос, модель, вариант и город должны быть заполнены');
  const input = values.offers ? JSON.parse(await readFile(values.offers, 'utf8')) : { offers: [] };
  const targetRub = target === undefined ? null : target.trim() ? Number(target) : NaN;
  const comparison = compareOffers(input.offers, { model, variant, city, targetRub });
  const access = offline ? [] : await checkSources(query, city);
  console.log(JSON.stringify({ query, city, model, variant, targetRub, access, ...comparison }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
