import { defaultProduct, matchesProduct, modelPattern, productName } from './catalog.mjs';
import { shopLink } from './shops.mjs';

export const marketplaces = [
  { id: 'wb', name: 'Wildberries', host: 'www.wildberries.ru', search: '/catalog/0/search.aspx', term: 'search', card: /^\/catalog\/\d+\/detail\.aspx$/ },
  { id: 'ozon', name: 'Ozon', host: 'www.ozon.ru', search: '/search/', term: 'text', card: /^\/product\/(?:[^/]*-)?\d+\/?$/ },
  { id: 'market', name: 'Яндекс Маркет', host: 'market.yandex.ru', search: '/search', term: 'text', card: /^\/card\/(?:[^/]+\/)?\d+\/?$/ },
  { id: 'ali', name: 'AliExpress', host: 'aliexpress.ru', search: '/wholesale', term: 'SearchText', card: /^\/item\/(?:1_)?\d+\.html$/ },
];

const ozonModelFilters = new Map([['google pixel 10 pro', '101871530']]);
const ozonStorageFilters = new Map([[512, '100956392']]);
const wbSearchAliases = new Map([['vivo x300 pro', 'mediatek dimensity 95']]);

const wrongProduct = /(?:(?:чехол|пл[её]нка|защитное стекло|муляж|дисплей|аккумулятор)\s+(?:для|на)|^(?:чехол|пл[её]нка|стекло|муляж|дисплей|аккумулятор|запчасть|зарядное устройство)(?![\p{L}\p{N}])|восстановленн(?:ый|ая)|refurbished|уцен[ке]к?а|витринный|\bused\b|\bpre-owned\b|б\s*\/\s*у)/iu;
const photoAccessory = /(?<!\p{L})(?:фото[\s-]?(?:набор|комплект)\p{L}*|(?:набор|комплект)(?:\s*\([^)]{1,100}\))?\s+для\s+(?:фото\p{L}*|(?:мобильной\s+)?съ[её]мки)|(?:теле)?объектив\p{L}*|телеконвертер\p{L}*|держател\p{L}*|фоторукоят\p{L}*|(?:photography|photo|lens|camera)\s+kit|(?:camera|phone)\s+grip)(?!\p{L})/iu;
const phoneNoun = /(?<!\p{L})(?:смартфон|мобильный\s+телефон|smartphone)(?!\p{L})/iu;
const phoneExcluded = /(?:без\s+(?:смартфона|телефона)|(?:телефон|смартфон)\s+не\s+(?:входит|включ[её]н)|phone\s+not\s+included)/iu;
const rubles = /(?:\d{1,3}(?:[ \u00a0\u202f\u2009\u2006]\d{3})+|\d+)(?:[,.]\d{1,2})?\s*₽/u;
const capacities = '2048|1024|512|256|128|64|[12]\\s*(?:тб|tb)';
const configuration = new RegExp(`(?<![\\p{L}\\p{N}])(\\d{1,2})(?:\\s*(?:гб|gb)\\s*[/+×xх-]?\\s*|\\s*[/+×xх \\t-]\\s*)(${capacities})(?!\\d)`, 'giu');
const storageTokens = new RegExp(`(?<![\\p{L}\\p{N}])(${capacities})(?!\\d)(?:\\s*(?:гб|gb))?(?![\\p{L}\\p{N}])`, 'giu');
const tidy = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const ratingNumber = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const percentNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const capacity = value => /тб|tb/iu.test(value) ? Number.parseInt(value, 10) * 1024 : Number(value);

export function ratingLabel(rating) {
  if (!rating) return '';
  if (rating.value == null) return rating.count ?? '';
  const score = rating.scale === 100 ? `${percentNumber.format(rating.value)}%` : `${ratingNumber.format(rating.value)} / 5`;
  return rating.count ? `${score} · ${rating.count}` : score;
}

function ratingOf(raw, scale, count) {
  const score = tidy(raw);
  const value = Number(score.replace(',', '.'));
  return /^\d{1,3}(?:[.,]\d{1,2})?$/u.test(score) && value <= scale ? { value, scale, count } : undefined;
}

function productRatingOf(content) {
  const text = tidy(content);
  if (/^(?:нет отзывов|отзывов пока нет)$/iu.test(text)) return { value: null, scale: 5, count: '0 отзывов' };
  const score = text.match(/^[0-5](?:[.,]\d{1,2})?(?=\s|[·•]|$)/u)?.[0];
  const count = text.match(/\d[\d ,.]*\s+(?:отзыв(?:ов|а)?|оцен(?:ок|ка|ки))(?!\p{L})/giu) ?? [];
  return ratingOf(score, 5, count.find(label => /отзыв/iu.test(label)) ?? count[0]);
}

export function configurations(text) {
  const pairs = [...text.matchAll(configuration)].map(match => ({ ram: Number(match[1]), storage: capacity(match[2]) }));
  const sizes = new Map(pairs.map(item => [item.storage, item]));
  for (const match of text.replace(configuration, ' ').matchAll(storageTokens)) {
    const storage = capacity(match[1]);
    if (!sizes.has(storage)) sizes.set(storage, { ram: null, storage });
  }
  return [...sizes.values()];
}
const amount = value => {
  const found = String(value ?? '').match(rubles)?.[0];
  return found ? Number(found.replace(/[^\d,.]/g, '').replace(',', '.')) : null;
};

const normalizeCity = value => tidy(value).toLocaleLowerCase('ru').replace(/ё/gu, 'е');
const locality = value => tidy(value).replace(/^(?:г\.\s*|город\s+|р\.?\s*п\.?\s+|пгт\.?\s+)/iu, '').split(',')[0].trim();

function isStreetAddress(value) {
  const address = tidy(value);
  return /(?:^|\s)(?:ул\.|улица|переулок|пер\.|проспект|пр-кт|шоссе|набережная|наб\.|проезд|бульвар|площадь)(?=\s|$)/iu.test(address.split(',')[0])
    || /^[^,]+,\s*\d/u.test(address);
}

function offerLocation(lines, city, details, deliveryLine) {
  const target = normalizeCity(city);
  const isPlace = value => value && !/^(?:в наличии|нет в наличии|не доставляется|доставка|пункт[ыа]? выдачи|курьер\p{L}*|условия|(?:выберите|укажите) (?:город|адрес)|со склада|позже)(?:\s|$)/iu.test(value);
  const destination = [details?.destination, deliveryLine].find(isPlace);
  if (destination && !isStreetAddress(destination)) {
    const deliveryCity = locality(destination);
    return { deliveryCity, region: normalizeCity(deliveryCity) === target };
  }
  if (isStreetAddress(destination)) return { region: false, pickupCityUnknown: true };
  const region = lines.slice(0, 36).some(line => normalizeCity(locality(line)) === target);
  return { region, deliveryCity: region ? city : undefined };
}

function wildberriesShipping(delivery, lines) {
  const label = /^(?:(?:стоимость\s+|платная\s+)?доставк[аи](?:\s+в\s+пункт выдачи)?\s*[:—–-]?\s*)/iu;
  const free = /^(?:бесплатно|бесплатная доставка|доставка бесплатна|бесплатна|включена в стоимость)[.!]?$/iu;
  const money = new RegExp(`^${rubles.source}$`, 'u');
  const inCard = String(delivery ?? '').split('\n').map(tidy).filter(Boolean);
  const explicit = lines.flatMap((line, index) => {
    if (label.test(line)) return [line.replace(label, '') ? line : `${line} ${lines[index + 1] ?? ''}`.trim()];
    return free.test(line) && /доставк/iu.test(line) ? [line] : [];
  });
  for (const line of [...inCard, ...explicit]) {
    const value = line.replace(label, '');
    if (free.test(line) || free.test(value)) return 0;
    if (money.test(value)) return amount(value);
  }
  return null;
}

export function versionOf(text) {
  const positive = withoutFirmware(text).replace(/(?:\bnot\b|(?<!\p{L})не)\s+(?:является\s+)?(?:глобальн\p{L}*\s+верси\p{L}*|китайск\p{L}*\s+верси\p{L}*|российск\p{L}*\s+верси\p{L}*|ростест|global\s+version|chinese\s+version|eac)/giu, ' ');
  const found = [
    ['CN', /(?:\b(?:cn|china)\b|китайск\p{L}*\s+(?:верси|модификаци)\p{L}*|верси\p{L}*\s+для\s+(?:рынка\s+)?китая|chinese\s+version)/iu],
    ['RU', /(?:\b(?:ru|russia|eac)\b|(?<!\p{L})РСТ(?!\p{L})|ростест|российск\p{L}*\s+верси\p{L}*|верси\p{L}*\s+для\s+(?:рынка\s+)?россии)/iu],
    ['Global', /(?:\bglobal(?:\s+version)?\b|глобальн\p{L}*\s+верси\p{L}*|международн\p{L}*\s+верси\p{L}*|глобалк\p{L}*)/iu],
  ].filter(([, pattern]) => pattern.test(positive)).map(([version]) => version);
  if (found.includes('RU') && found.includes('Global') && !found.includes('CN')) return 'RU';
  return found.length === 1 ? found[0] : null;
}

function withoutFirmware(text) {
  return tidy(text).replace(/\bglobal\s+(?:firmware|rom)\b|глобальн\p{L}*\s+(?:верси\p{L}*\s+)?прошивк\p{L}*/giu, ' ');
}

export function versionEvidence(description) {
  const text = withoutFirmware(description);
  return text.match(/(?:(?:(?<!\p{L})не|\bnot)\s+(?:является\s+)?)?(?:[\p{L}]+\s+верси\p{L}*|верси\p{L}*\s+для\s+(?:рынка\s+)?(?:китая|россии)|\b(?:global|chinese)\s+version\b|ростест(?:\s*\(eac\))?|(?<!\p{L})РСТ(?!\p{L}))/giu)?.join(' ') ?? '';
}

export function cardLink(value) {
  try {
    const url = new URL(value);
    if (url.origin === 'https://wildberries.ru') url.hostname = 'www.wildberries.ru';
    const source = marketplaces.find(item => url.hostname === item.host);
    if (!source || url.origin !== `https://${source.host}` || url.username || url.password || !source.card.test(url.pathname)) return null;
    const fields = source.id === 'ali' ? ['sku_id'] : source.id === 'market' ? ['do-waremd5'] : [];
    const query = new URLSearchParams();
    for (const name of fields) if (url.searchParams.has(name)) query.set(name, url.searchParams.get(name));
    return { source, url: `${url.origin}${url.pathname}${query.size ? `?${query}` : ''}` };
  } catch {
    return null;
  }
}

export function offerKey(value) {
  const link = cardLink(value);
  if (link?.source.id === 'ozon') return `ozon:${new URL(link.url).pathname.match(/(\d+)\/?$/u)[1]}`;
  return link?.url ?? value;
}

export function offerRowKey(row) {
  const key = offerKey(row.url);
  return row.fromSellerList ? `ozon-seller-list:${row.sellerListKey ?? key}` : key;
}

export function matchesPhoneOffer(value, product) {
  const title = tidy(value);
  if (!matchesProduct(title, product) || wrongProduct.test(title)) return false;
  const accessory = photoAccessory.exec(title);
  if (!accessory) return true;
  if (phoneExcluded.test(title)) return false;
  const before = title.slice(0, accessory.index);
  return phoneNoun.test(before) || /(?:\+|(?<!\p{L})(?:с|with))\s*$/iu.test(before) && matchesProduct(before, product);
}

export function marketSearchLink(source, city, term, sortByPrice = true) {
  const url = new URL(source.search, `https://${source.host}`);
  url.searchParams.set(source.term, term);
  if (source.id === 'wb' && sortByPrice) url.searchParams.set('sort', 'priceup');
  return url.href;
}

export function searchLinks(source, city, product = defaultProduct) {
  const name = productName(product);
  const memory = product.storage >= 1024 ? `${product.storage / 1024} ТБ` : String(product.storage);
  const configured = product.storage ? `${name} ${memory}` : name;
  const regional = { CN: ['CN', 'китайская версия'], RU: ['Ростест', 'EAC'], Global: ['Global', 'глобальная версия'], any: ['Ростест'] };
  const terms = [source.id === 'wb' ? name.toLowerCase() : name, ...(configured === name ? [] : [configured]), ...regional[product.version].map(tag => `${configured} ${tag}`)];
  if (product.model === 'X300 Pro' && product.brand === 'vivo' && product.storage === 512 && product.version === 'any') terms.push(`${name} 12 512`);
  const wbAlias = source.id === 'wb' && wbSearchAliases.get(name.toLowerCase());
  const alternateTerm = wbAlias ? `${name.toLowerCase()} ${wbAlias}` : null;
  if (alternateTerm) terms.push(alternateTerm);
  // The title-specific WB search needs relevance sorting to avoid pages of unrelated cheap items.
  const searches = [...new Set(terms)].map(term => marketSearchLink(source, city, term, term !== alternateTerm));
  const ozonModel = source.id === 'ozon' && ozonModelFilters.get(name.toLowerCase());
  if (!ozonModel) return searches;
  const filtered = new URL(searches[0]);
  filtered.searchParams.set('exactmodels', ozonModel);
  const ozonStorage = ozonStorageFilters.get(product.storage);
  if (ozonStorage) filtered.searchParams.set('volumememoryphone', ozonStorage);
  return [filtered.href, ...searches];
}

export function pickCandidates(entries, exact, limit = 10, product = defaultProduct, minimumPrice = 0) {
  const offers = new Map();
  const model = new RegExp(modelPattern(product), 'iu');
  for (const entry of entries) {
    const link = cardLink(entry.url);
    if (!link || !matchesPhoneOffer(entry.title, product)) continue;
    const sizes = configurations(entry.title.replace(model, ' '));
    if (product.storage && sizes.length && !sizes.some(size => size.storage === product.storage)) continue;
    const version = versionOf(entry.title);
    if (product.version !== 'any' && version && version !== product.version) continue;
    const size = sizes.find(item => !product.storage || item.storage === product.storage);
    const found = { ...entry, url: link.url, group: `${version ?? ''}/${size?.storage ?? ''}/${size?.ram ?? ''}` };
    const previous = offers.get(link.url);
    if (!previous || (found.price ?? Infinity) < (previous.price ?? Infinity)) offers.set(link.url, found);
  }
  const sorted = [...offers.values()].sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  const priority = sorted.filter(item => (item.price ?? Infinity) >= minimumPrice);
  const firstInGroup = new Map();
  for (const item of priority) if (!firstInGroup.has(item.group)) firstInGroup.set(item.group, item.url);
  const order = [...priority.slice(0, 3).map(item => item.url), ...firstInGroup.values(), ...priority.map(item => item.url), ...sorted.map(item => item.url)];
  return [...new Set([...exact, ...order])].slice(0, limit + exact.length);
}

function offerLink(capture) {
  const added = capture.shop;
  const addedUrl = added && shopLink(capture.url, added);
  return addedUrl ? { source: { id: 'custom', name: added.name }, url: addedUrl } : cardLink(capture.url);
}

function productDetails(lines, start) {
  const details = lines.slice(start, start + 115);
  const end = details.findIndex(line => /^(?:рекомендуем также|похожие товары|покупают вместе|с этим товаром покупают|оценки\s*\d*|отзывы о товаре|отзывы и вопросы)$/iu.test(line));
  return end < 0 ? details : details.slice(0, end);
}

function offerCostLines(body) {
  const caption = '(?:пошлина|таможенн\\p{L}*\\s+(?:плат[её]ж|пошлина)|доплата за таможенн\\p{L}*\\s+плат[её]ж)';
  const figure = `\\s*${rubles.source}`;
  return body.replace(/^([\d ,.\u00a0\u202f\u2009\u2006]+)\n₽(?:\n|$)/gmu, '$1 ₽\n')
    .replace(new RegExp(`^([+~≈]${figure})\\n(${caption})$`, 'gimu'), '$1 $2')
    .replace(new RegExp(`^(${caption}:?)\\n([+~≈]?${figure})$`, 'gimu'), '$1 $2')
    .split('\n');
}

function customsCharge(direct, lines) {
  const noCharge = /(?:без пошлины|пошлина (?:включена|не требуется)|(?:отправка|доставка) из России)/iu;
  const shown = tidy(direct);
  if (noCharge.test(shown)) return { duty: 0, approximateDuty: false };
  const dutyLine = amount(shown) !== null ? shown : lines.find(line => /пошлин|таможенн\p{L}*\s+плат/iu.test(line) && amount(line) !== null);
  return {
    duty: dutyLine ? amount(dutyLine) : lines.some(line => noCharge.test(line)) ? 0 : null,
    approximateDuty: Boolean(dutyLine && /[≈~]|примерно|ориентировочно/iu.test(dutyLine)),
  };
}

export function extractOffer(capture, city, requested = defaultProduct) {
  const link = offerLink(capture);
  const title = tidy(capture.title);
  if (!link || !matchesPhoneOffer(title, requested)) return null;
  const lines = capture.lines.map(tidy).filter(Boolean).slice(0, 220);
  const firstTitle = lines.findIndex(line => matchesProduct(line, requested));
  const heading = link.source.id === 'wb' ? lines.find(line => /^(?:[\d,″\s]+)?(?:оригинальный )?смартфон/i.test(line) && matchesProduct(line, requested)) ?? title : title;
  const start = lines.indexOf(heading);
  const product = productDetails(lines, Math.max(start, firstTitle, 0));
  const ozonDetails = link.source.id === 'ozon' ? capture.ozonDetails : undefined;
  if (ozonDetails?.refurbished || wrongProduct.test(product.slice(0, 32).join(' '))) return null;

  const selected = product.findIndex(line => /^комплект:/iu.test(line));
  const sku = selected >= 0 ? product[selected].replace(/^комплект:\s*/iu, '') || product[selected + 1] || '' : '';
  const specsLines = product.slice(0, link.source.id === 'ali' ? 45 : 37);
  const capacityIndex = specsLines.findIndex(line => /^(?:объ[её]м\s+)?(?:встроенн\p{L}* памят\p{L}*|накопитель|память устройства)(?:\s*\([^)]*\))?(?::|$)/iu.test(line));
  const spec = capacityIndex < 0 ? '' : specsLines[capacityIndex].includes(':') ? specsLines[capacityIndex].split(':').at(-1) : specsLines[capacityIndex + 1] ?? '';
  const titleSizes = configurations(heading.replace(new RegExp(modelPattern(requested), 'iu'), ' '));
  const chosenSizes = configurations(sku);
  // Use only the selected SKU's structured specifications on Ozon.
  const ozonStorage = configurations(ozonDetails?.storage ?? '');
  const ozonRam = tidy(ozonDetails?.ram).match(/^(\d{1,2})(?:\s*(?:гб|gb))?$/iu);
  const specSizes = link.source.id === 'ozon' && ozonStorage.length === 1
    ? [{ storage: ozonStorage[0].storage, ram: ozonRam ? Number(ozonRam[1]) : null }]
    : link.source.id === 'ali' || link.source.id === 'ozon' ? [] : configurations(spec);
  const sizes = chosenSizes.length ? chosenSizes : specSizes.length ? specSizes : titleSizes;
  if (sizes.length !== 1 || (requested.storage && sizes[0].storage !== requested.storage)) return null;
  const { storage } = sizes[0];
  const ram = sizes[0].ram ?? (ozonRam ? Number(ozonRam[1]) : null) ?? titleSizes.find(size => size.storage === storage)?.ram ?? null;

  const specs = specsLines.join('\n');
  const versionText = specs.match(/(?:^|\n)(?:версия|региональная версия)\s*:?(?:\s*\n)?\s*([^\n]+)/imu)?.[1];
  const aliOptions = link.source.id === 'ali' ? product.slice(0, 40).filter(line => /^(?:китайская|российская) версия$/iu.test(line)).join(' ') : '';
  const declaredVersion = link.source.id === 'ali' && matchesProduct(capture.declaredVersion ?? '', requested)
    ? capture.declaredVersion : '';
  const ozonVersion = tidy(ozonDetails?.version);
  const regionalCode = /^(?:USA|JP|EU)$/iu.test(ozonVersion) ? ozonVersion : link.source.id === 'ozon' && !ozonVersion
    ? heading.match(/\b(USA|JP|EU)\s+(?=\d{1,2}\s*[/+])/iu)?.[1] : undefined;
  const version = regionalCode?.toUpperCase() ?? versionOf([heading, versionText, aliOptions, declaredVersion, ozonVersion,
    versionEvidence(capture.description)].filter(Boolean).join(' '));
  if (requested.version !== 'any' && requested.version !== version) return null;
  const offer = checkedOffer(capture, link, heading, lines, product, city, 1000);
  if (!offer) return null;
  const { duty, shipping } = offer;
  return {
    ...offer, version, ram, storage, complete: duty !== null && shipping !== null && version !== null,
    ...(link.source.id === 'ozon' && capture.ozonSellerFloor ? { sellerFloor: capture.ozonSellerFloor, sellerFloorUrl: capture.ozonSellerFloorUrl } : {}),
    ...(Array.isArray(capture.ozonSellerOffers) && { sellerOffers: capture.ozonSellerOffers }),
    missing: [!version && 'версия', duty === null && 'пошлина', shipping === null && 'доставка'].filter(Boolean),
  };
}

export function extractGoodsOffer(capture, city, lookup, diagnostic) {
  const link = offerLink(capture);
  const title = tidy(capture.title);
  if (!link || !title) return rejectGoods(diagnostic, 'Нет ссылки или заголовка');
  const lines = capture.lines.map(tidy).filter(Boolean).slice(0, 220);
  const product = productDetails(lines, Math.max(lines.indexOf(title), 0));
  const identity = capture.brand ? `${title} ${capture.brand}` : title;
  if (!lookup.matches(identity, capture.specifications)) return rejectGoods(diagnostic, 'Не совпадает модель или характеристика');
  const offer = checkedOffer(capture, link, title, lines, product, city, 1, diagnostic);
  return offer && { ...offer, best: bestPrice(offer) };
}

function rejectGoods(diagnostic, reason) {
  if (diagnostic) diagnostic.reason = reason;
  return null;
}

function checkedOffer(capture, link, heading, lines, product, city, minimumPrice, diagnostic) {
  const body = product.join('\n');
  const ozonDetails = link.source.id === 'ozon' ? capture.ozonDetails : undefined;
  const soldOut = /^(?:нет в наличии|нет в продаже|товар закончился|товар недоступен|раскупили|скоро в продаже)$/imu.test(body);
  const inStock = ozonDetails?.inStock || (!ozonDetails?.hasSale && !soldOut
    && /^(?:добавить в корзину|в корзину|купить сейчас|в наличии(?:\s|$)|осталось \d+ шт\.)/imu.test(body));
  if (diagnostic) diagnostic.inStock = inStock;
  if (!inStock) return rejectGoods(diagnostic, soldOut ? 'Нет в наличии' : 'Наличие не подтверждено');

  const costLines = offerCostLines(body);
  if (ozonDetails?.hasSale && !ozonDetails.priceText) return rejectGoods(diagnostic, 'Цена не прочитана');
  const priceLines = ozonDetails?.priceText ? offerCostLines(ozonDetails.priceText).map(tidy).filter(Boolean) : costLines;
  const { duty, approximateDuty } = customsCharge(ozonDetails?.duty ?? capture.wbPricing?.duty, costLines);
  const listedPriceLine = priceLines.findIndex(line => {
    const value = amount(line);
    return value !== null && value >= minimumPrice && !/пошлин|тамож|плат[её]ж|купоном|(?:^|\s)от\s|в мес|на сч[её]те/iu.test(line);
  });
  const wbPrice = link.source.id === 'wb' ? amount(capture.wbPricing?.current) : null;
  if (listedPriceLine < 0 && wbPrice === null) return rejectGoods(diagnostic, 'Цена не прочитана');

  let price = wbPrice ?? amount(priceLines[listedPriceLine]);
  let condition = null;
  let promo = null;
  if (link.source.id === 'wb') {
    const matchingHint = (capture.searchPrices ?? []).find(hint => hint.price === price && hint.condition);
    const nearby = costLines.slice(Math.max(0, listedPriceLine - 1), listedPriceLine + 4).join(' ');
    const tags = [capture.wbPricing?.labels, nearby, matchingHint?.condition].filter(Boolean).join(' ');
    const wallet = /(?:[сc]\s+wb\s+кошельком|wb\s+кошел[её]к|wallet)/iu.test(tags);
    const club = /(?:[сc]\s+wb\s+клубом|wb\s+клуб|club[-_ ]?price)/iu.test(tags);
    condition = [wallet && 'WB Кошелёк', club && 'WB Клуб'].filter(Boolean).join(' + ')
      || (capture.wbPricing?.signedIn ? 'Цена в текущем аккаунте WB' : null);
  }
  if (link.source.id === 'market' && /^(?:Пэй|с картой Яндекс Пэй)$/iu.test(costLines[listedPriceLine + 1] ?? '')) condition = 'Яндекс Пэй';
  if (link.source.id === 'ozon' && /^с банками(?: ozon)?$/iu.test(priceLines[listedPriceLine + 1] ?? '')) {
    const regular = priceLines.findIndex((line, index) => index > listedPriceLine && /^с другими банками$/iu.test(line));
    // Ozon can display a crossed-out price between the current price and its payment label.
    const regularPrice = regular > 0 ? priceLines.slice(listedPriceLine + 2, regular)
      .filter(line => !/пошлин|тамож/iu.test(line)).map(amount).find(value => value >= minimumPrice) : null;
    if (regularPrice) {
      promo = { price, condition: 'С банками Ozon' };
      price = regularPrice;
    } else {
      condition = 'С банками Ozon';
    }
  }
  if (link.source.id === 'ali') {
    const coupon = costLines.findIndex(line => /^взять купон/iu.test(line));
    const discounted = coupon > 0 ? amount(costLines[coupon - 1]) : null;
    if (discounted && discounted < price) promo = { price: discounted, condition: 'С купоном' };
  }

  const included = link.source.id === 'ozon' && /(?:пункты выдачи ozon|курьерской службой партнёра)\n[^\n]+\nвходит в заказ/iu.test(body);
  const deliveryPrices = costLines.flatMap((line, index) => {
    if (!/(?:пункт выдачи|курьером|^курьерская доставка)/iu.test(line) || /открыть|доставк\p{L}* по клику из/iu.test(line)) return [];
    const joined = `${line} ${costLines[index + 1] ?? ''}`;
    if (link.source.id === 'wb' && /(?:бесплатно\s+от[\s\d]|бесплатно при заказе|бесплатно с wb)/iu.test(joined)) return [];
    const cost = amount(joined);
    return /бесплатно/iu.test(joined) ? [0] : cost === null ? [] : [cost];
  });
  const wbShipping = link.source.id === 'wb' ? wildberriesShipping(capture.wbPricing?.delivery, costLines) : null;
  const shipping = wbShipping ?? (included ? 0 : deliveryPrices.length ? Math.min(...deliveryPrices) : null);
  const ozonDelivery = link.source.id === 'ozon' ? product.findIndex(line => /^доставка и возврат$/iu.test(line)) : -1;
  const location = offerLocation(lines, city, ozonDetails, ozonDelivery < 0 ? undefined : product[ozonDelivery + 1]);
  const costs = (duty ?? 0) + (shipping ?? 0);
  const subtotal = Math.round((price + costs) * 100) / 100;
  if (promo) promo.subtotal = Math.round((promo.price + costs) * 100) / 100;
  const timeLeft = product.find(line => /до конца акции/iu.test(line))?.match(/(\d{1,2}:\d{2}:\d{2})/u)?.[1] ?? null;
  let info = capture.sellerInfo;
  if (link.source.id === 'ozon') {
    const start = product.indexOf('Магазин');
    const block = start < 0 ? [] : product.slice(start + 1, start + 10);
    const go = block.findIndex(line => /^(?:перейти|перейти в магазин)$/iu.test(line));
    if (go > 0) info = { name: block[go - 1], score: block[go + 1] };
  }
  const seller = tidy(info?.name).slice(0, 110) || undefined;
  const scale = info?.scale === 100 ? 100 : 5;
  const count = tidy(info?.count);
  const sellerRating = seller ? ratingOf(info?.score, scale, /^\d[\d ,.]*\s*(?:оцен\p{L}*|отзыв\p{L}*)$/iu.test(count) ? count : undefined) : undefined;
  return {
    source: link.source.name, seller, sellerRating, url: link.url, title: heading, price, condition, promo, duty, addedShop: link.source.id === 'custom',
    approximateDuty, shipping, ...location, subtotal, timeLeft, productRating: productRatingOf(capture.productReviews),
  };
}

export function bestPrice(row) {
  return row.promo && row.promo.price < row.price ? row.promo : { price: row.price, condition: row.condition, subtotal: row.subtotal };
}

// Approximate the €200 limit in roubles for smartphones when the store shows no customs amount.
const underDutyFreeEstimate = price => price > 0 && price <= 20_000;

export function canCheckThreshold(row, basis) {
  return basis === 'phone' || row.duty != null;
}

export function makeComparison(captures, city, threshold, basis = 'total', product = defaultProduct, minimumPrice = 0) {
  const indexed = new Map();
  for (const capture of captures) {
    const row = extractOffer(capture, city, product);
    if (!row) continue;
    const best = bestPrice(row);
    indexed.set(offerKey(row.url), assessThreshold({ ...row, best }, basis, threshold));
  }
  const rows = withOzonSellerRows([...indexed.values()], basis, threshold, minimumPrice);
  return { city, minimumPrice, threshold, basis, rows };
}

export function assessThreshold(row, basis, threshold) {
  const phoneOnly = basis === 'phone';
  const inferNoDuty = row.duty == null && underDutyFreeEstimate(row.price);
  const offer = inferNoDuty ? {
    ...row, duty: 0, approximateDuty: true, missing: row.missing?.filter(label => label !== 'пошлина'),
  } : row;
  const canCheck = canCheckThreshold(offer, basis);
  const thresholdComparable = canCheck && (phoneOnly || offer.shipping != null);
  const sortPrice = phoneOnly ? offer.best.price : offer.best.subtotal;
  const regular = phoneOnly ? offer.price : offer.subtotal;
  return {
    ...offer, thresholdComparable, sortPrice,
    belowThreshold: thresholdComparable && offer.version !== null && !offer.condition && (phoneOnly || !offer.approximateDuty) && regular < threshold,
    potentiallyBelow: canCheck && sortPrice < threshold,
  };
}

export function matchesThreshold(row) {
  // Saved results can still have the flag from when missing delivery had its own group.
  return row.potentiallyBelow || (row.needsPriceConfirmation && canCheckThreshold(row, 'total') && row.shipping == null);
}

export function groupOffers(rows) {
  return {
    matches: rows.filter(matchesThreshold),
    others: rows.filter(row => !matchesThreshold(row)),
  };
}

export function withOzonSellerRows(rows, basis, threshold, minimumPrice = 0) {
  const cards = rows.filter(row => !row.fromSellerList);
  const ozon = cards.filter(row => row.source === 'Ozon');
  const visible = cards.filter(row => row.best.price >= minimumPrice);
  if (ozon.some(row => Array.isArray(row.sellerOffers))) {
    visible.push(...ozonPanelRows(ozon, basis, threshold, minimumPrice));
    return visible.sort((left, right) => left.sortPrice - right.sortPrice);
  }
  const candidates = ozon.filter(row => Number.isSafeInteger(row.sellerFloor) && row.sellerFloor > 0
    && row.sellerFloor >= minimumPrice && row.sellerFloor < row.best.price);
  const cheapest = candidates.sort((left, right) => left.sellerFloor - right.sellerFloor).find(row => {
    const alternate = cardLink(row.sellerFloorUrl);
    if (alternate?.source.id === 'ozon') return !ozon.some(offer => offerKey(offer.url) === offerKey(alternate.url));
    return !ozon.some(offer => offer.storage === row.storage && offer.ram === row.ram
      && ((row.version == null || offer.version === row.version) && offer.best.price <= row.sellerFloor
        || offer.version == null && offer.best.price === row.sellerFloor));
  });
  if (cheapest) {
    const alternate = URL.canParse(cheapest.sellerFloorUrl) ? new URL(cheapest.sellerFloorUrl) : null;
    const url = alternate?.origin === 'https://www.ozon.ru' && !alternate.username && !alternate.password ? alternate.href : cheapest.url;
    visible.push(ozonSellerRow(cheapest, { url, price: cheapest.sellerFloor }, basis, threshold));
  }
  return visible.sort((left, right) => left.sortPrice - right.sortPrice);
}

function ozonSellerRow(card, offer, basis, threshold) {
  const { price, url, sellerName, sellerListKey } = offer;
  const { title, version, ram, storage } = card;
  const shown = customsCharge(offer.duty, offerCostLines(offer.customsText ?? ''));
  const estimate = shown.duty == null && !underDutyFreeEstimate(price) && card.duty > 0 ? estimateOzonSellerDuty(card, price) : null;
  const duty = shown.duty ?? estimate;
  const approximateDuty = estimate != null || shown.approximateDuty;
  const subtotal = Math.round((price + (duty ?? 0)) * 100) / 100;
  const condition = ['Цена из списка продавцов Ozon', estimate != null && 'Пошлина оценена по цене предложения'].filter(Boolean).join(' · ');
  return assessThreshold({
    source: 'Ozon', url, title, version, ram, storage,
    seller: tidy(sellerName) || undefined, sellerListKey, price, condition,
    subtotal, best: { price, subtotal, condition },
    duty, approximateDuty, shipping: null, complete: false, fromSellerList: true,
    missing: version ? [] : ['версия'],
  }, basis, threshold);
}

function estimateOzonSellerDuty(card, price) {
  // For the same imported phone, the fixed fee and duty-free allowance cancel in the price delta.
  // Use the ordinary card price as the reference for Ozon's displayed customs payment.
  const customsRate = 0.15;
  const fixedFee = 689;
  const payment = card.duty + (price - card.price) * customsRate;
  return payment > fixedFee ? Math.round(payment) : 0;
}

function ozonPanelRows(cards, basis, threshold, minimumPrice) {
  const checked = new Set(cards.map(row => offerKey(row.url)));
  const offers = new Map();
  for (const card of cards) {
    const listed = card.sellerOffers?.filter(({ price }) => Number.isSafeInteger(price) && price > 0) ?? [];
    if (!listed.length && card.sellerFloor > 0 && card.sellerFloor < card.best.price) listed.push({ price: card.sellerFloor });
    for (const offer of listed) {
      const { price, offerUrl, sellerUrl, sellerName } = offer;
      if (price < minimumPrice) continue;
      const link = cardLink(offerUrl);
      if (offerUrl && link?.source.id !== 'ozon') continue;
      const directKey = link && offerKey(link.url);
      if (checked.has(directKey)) continue;
      const shop = URL.canParse(sellerUrl) ? new URL(sellerUrl) : null;
      if (sellerUrl && (shop?.origin !== 'https://www.ozon.ru' || shop.username || shop.password || !/^\/seller\/[^/]+\/?$/.test(shop.pathname))) continue;
      if (sellerName && tidy(sellerName).toLowerCase() === tidy(card.seller).toLowerCase() && price >= card.best.price) continue;
      const { version, ram, storage } = card;
      const sellerListKey = directKey ?? (shop && JSON.stringify([shop.pathname.replace(/\/$/u, ''), version, ram, storage])) ?? offerKey(card.url);
      if (price >= (offers.get(sellerListKey)?.price ?? Infinity)) continue;
      offers.set(sellerListKey, ozonSellerRow(card, { ...offer, url: link?.url ?? card.url, sellerListKey }, basis, threshold));
    }
  }
  return [...offers.values()].sort((left, right) => left.best.price - right.best.price).slice(0, 3);
}
