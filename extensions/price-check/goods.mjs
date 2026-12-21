const capacity = /(?<![\p{L}\p{N}])(\d+(?:[,.]\d+)?)\s*(tb|тб|gb|гб)(?![\p{L}\p{N}]|\s*\/\s*(?:с|сек|s)(?!\p{L}))/giu;
const capacityToken = /^capacity\d+$/u;
const ssdCharacteristic = /^(?:m2|nvme|ssd|pcie|sata|\d+\.\d+|gen\d+)$/u;
const accessoryName = /радиатор|корпус|адаптер|переходник|креплени|ремеш|браслет|чехол|стекло|пл[её]нк|heatsink|enclosure|adapter|strap|case|protector/iu;
const accessory = /(?<!\p{L})(?:радиатор\p{L}*|корпус\p{L}*|адаптер\p{L}*|переходник\p{L}*|креплени\p{L}*|ремеш\p{L}*|браслет\p{L}*|чехол\p{L}*|стекло|пл[её]нк\p{L}*|heatsink|enclosure|adapter|strap|case|protector)\s+(?:для|for)\s/iu;
const watchAccessory = /^(?:(?:сменный|защитный|защитное|защитная|силиконовый|металлический|магнитная|кожаный)\s+)?(?:ремешок|браслет|чехол|стекло|пл[её]нка|зарядка|зарядное устройство|кабель|strap|case|protector)(?!\p{L})/iu;
const watchWords = new Set(['watch', 'умные', 'смарт', 'smart', 'часы', 'smartwatch']);
const watchParts = /(?:ремеш(?:ок|к[аиов]*)|браслет|стекл[оа]|чехол|пл[её]нк[аи]|зарядк[аи]|зарядное устройство|кабель|strap|case|protector)(?!\p{L})/iu;

function words(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/ё/gu, 'е')
    .replace(/\bwestern[\s-]+digital\b/gu, 'wd')
    .replace(/\bwd[\s_-]+black(?=[\s_-]+sn-?\d)/gu, 'wd')
    .replace(/\bm\s*[.-]\s*2\b/gu, 'm2')
    .replace(/\bpci[\s-]+e\b/gu, 'pcie')
    .replace(/\bpcie\s*(?=\d)/gu, 'pcie ')
    .replace(/(?<!\p{L})хуавей(?!\p{L})/gu, 'huawei')
    .replace(/(?<![\p{L}\p{N}])(?:fit|фит)[\s_-]*(\d+)(?:[\s_-]*(pro|про)(?!\p{L}))?/gu,
      (_, number, pro) => `fit ${number}${pro ? ' pro' : ''}`)
    .replace(/(?<=\p{L})-(?=\d)/gu, '')
    .replace(capacity, (_, quantity, unit) => {
      const size = Number(quantity.replace(',', '.'));
      const gb = /^(?:tb|тб)$/u.test(unit) ? size * 1000 : [1024, 2048, 4096, 8192].includes(size) ? size / 1024 * 1000 : size;
      return ` capacity${Math.round(gb)} `;
    })
    .match(/[\p{L}\p{N}]+(?:\.\d+)?/gu) ?? [];
}

function fitModel(tokens) {
  const fit = tokens.indexOf('fit');
  return fit >= 0 && /^\d+$/u.test(tokens[fit + 1] ?? '')
    ? `${tokens[fit + 1]}${tokens[fit + 2] === 'pro' ? ' pro' : ''}` : null;
}

export function goodsLookup(value) {
  const query = typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
  const queryWords = words(query);
  const watchFit = queryWords.includes('huawei') ? fitModel(queryWords) : null;
  const required = [...new Set(watchFit ? queryWords.filter(word => !watchWords.has(word)) : queryWords)];
  if (query.length < 2 || query.length > 150 || !required.length) throw new Error('Введи название товара длиной от 2 до 150 символов.');
  const capacities = required.filter(token => capacityToken.test(token));
  const hasModel = required.some(token => /\p{L}/u.test(token) && /\d/u.test(token) && !capacityToken.test(token) && !ssdCharacteristic.test(token));
  const identity = required.filter(token => !capacityToken.test(token) && !(hasModel && ssdCharacteristic.test(token)));
  const allowAccessory = accessoryName.test(query) || watchAccessory.test(query);

  function accepts(title) {
    if (!allowAccessory && (accessory.test(title) || (watchFit && watchAccessory.test(title)))) return false;
    if (watchFit && !allowAccessory) {
      // Listing links can start with prices and badges, ahead of the actual name.
      const prefix = title.split(/(?:huawei|хуавей|watch\s*fit|фит\s*\d)/iu)[0];
      if (watchParts.test(prefix) && !/(?:смарт[- ]?часы|умные часы|smartwatch)/iu.test(prefix)) return false;
      if (/(?:fit|фит)\s*\d+\s*\/\s*(?:\d+|pro|про)/iu.test(title)) return false;
    }
    const tokens = words(title);
    if (watchFit && fitModel(tokens) !== watchFit) return false;
    const listed = new Set(tokens);
    const otherCapacity = capacities.length && [...listed].some(token => capacityToken.test(token) && !capacities.includes(token));
    return !otherCapacity && identity.every(token => listed.has(token));
  }

  function matches(title, specifications) {
    const listed = new Set(words(`${title} ${specifications ?? ''}`));
    return accepts(title) && required.every(token => listed.has(token))
      && (!capacities.length || [...listed].every(token => !capacityToken.test(token) || capacities.includes(token)));
  }

  function variantPriority(title) {
    const model = watchFit && fitModel(words(title));
    if (model && model !== watchFit) return -1;
    return Number(accepts(title));
  }

  // A listing may omit the separately rendered brand. A URL may only
  // nominate a card for inspection, never establish the final identity.
  function candidateTitle(title, slug) {
    if (accepts(title) || !slug || variantPriority(slug) < 0) return title;
    const combined = [title, slug].join(' ');
    return accepts(combined) ? combined : title;
  }

  return { query, accepts, matches, variantPriority, candidateTitle, pattern: '[\\p{L}\\p{N}]' };
}

export function inGoodsPriceRange(price, { minimumPrice, maximumPrice }) {
  return (minimumPrice == null || price >= minimumPrice) && (maximumPrice == null || price <= maximumPrice);
}

export function goodsRangeLabel({ minimumPrice, maximumPrice }, rub) {
  return [minimumPrice != null && `от ${rub(minimumPrice)}`, maximumPrice != null && `до ${rub(maximumPrice)}`]
    .filter(Boolean).join(' ');
}

export function pickGoodsCards(entries, lookup, productLink, limit) {
  const eligible = entries.filter(entry => lookup.accepts(entry.title));
  const links = items => items.map(entry => productLink(entry.url)).filter(Boolean);
  // Listing prices only prioritize visits. A variant or a bank discount can change the final price.
  const priority = entry => {
    if (lookup.minimumPrice == null && lookup.maximumPrice == null) return 0;
    if (entry.price == null) return 1;
    return inGoodsPriceRange(entry.price, lookup) ? 0 : 2;
  };
  const sortedFirst = [...new Set(links(eligible.filter(entry => entry.fromPriceSort && priority(entry) === 0)))].slice(0, 2);
  const ranked = eligible.sort((left, right) =>
    priority(left) - priority(right)
    || Number(lookup.matches(right.title)) - Number(lookup.matches(left.title))
    || (left.price ?? Infinity) - (right.price ?? Infinity));
  return [...new Set([...sortedFirst, ...links(ranked)])].slice(0, limit);
}
