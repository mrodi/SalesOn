export const shopsKey = 'saleson-custom-shops';
export const disabledShopsKey = 'saleson-disabled-shops';

export async function disabledShops(api = chrome) {
  return new Set((await api.storage.local.get(disabledShopsKey))[disabledShopsKey] ?? []);
}

export function shopSettings(fields) {
  const site = String(fields.site ?? '').trim();
  const url = new URL(site.includes('://') ? site : `https://${site}`);
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password || url.port) {
    throw new Error('Укажите HTTPS-сайт магазина без логина и порта.');
  }
  const template = String(fields.template ?? '').trim();
  if (template && (!template.includes('{query}') || new URL(template.replaceAll('{query}', 'saleson'), url.origin).origin !== url.origin)) {
    throw new Error('Адрес поиска должен быть на сайте магазина и содержать {query}.');
  }
  return { id: url.hostname, site: url.origin, name: String(fields.name ?? '').trim().slice(0, 60) || url.hostname, template };
}

export function shopLink(value, shop) {
  try {
    const url = new URL(value, shop.site);
    if (url.origin !== shop.site || url.username || url.password) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

export const shopPermission = shop => `${shop.site}/*`;

export async function savedShops(api = chrome) {
  return (await api.storage.local.get(shopsKey))[shopsKey] ?? [];
}

// Used with scripting.executeScript in the store's tab. Keep this function self-contained.
export function inspectShopPage(mode, pattern, city) {
  const match = new RegExp(pattern, 'iu');
  if (mode === 'form') {
    for (const form of document.forms) {
      const field = form.querySelector('input[type="search"][name], input[name="q"], input[name="query"], input[name="search"], input[name="text"]');
      if (!field || form.method.toLowerCase() !== 'get') continue;
      const action = new URL(form.action, location.href);
      if (action.origin === location.origin) {
        action.searchParams.set(field.name, '{query}');
        return { template: action.href.replace('%7Bquery%7D', '{query}') };
      }
    }
    return {};
  }
  if (mode === 'search') {
    const links = [...document.querySelectorAll('a[href]')].flatMap(a => {
      const title = [a.innerText, a.getAttribute('aria-label'), a.querySelector('img')?.alt].filter(Boolean).join(' ').trim();
      return title && match.test(title) ? [{ url: a.href, title }] : [];
    });
    return { entries: links };
  }
  const products = [];
  function collect(item) {
    if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === 'object') {
      if ([item['@type']].flat().some(type => /(?:^|\/)Product$/iu.test(type ?? ''))) products.push(item);
      if (item['@graph']) collect(item['@graph']);
      if (item.mainEntity) collect(item.mainEntity);
    }
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { collect(JSON.parse(script.textContent)); } catch {}
  }
  const candidates = products.filter(item => match.test(item.name ?? ''));
  if (candidates.length !== 1) return {};
  const [product] = candidates;
  const offer = [product.offers].flat().filter(item => item && /(?:^|\/)InStock$/iu.test(item.availability ?? '')
    && item.priceCurrency === 'RUB' && item.price !== null && item.price !== '' && Number.isFinite(Number(item.price)) && Number(item.price) > 0);
  if (offer.length !== 1) return {};
  const price = Number(offer[0].price);
  const visible = document.body?.innerText ?? '';
  const shown = [...visible.matchAll(/([\d \u00a0\u202f]{3,})(?:[,.](\d{1,2}))?\s*(?:₽|руб\.?)/giu)].some(item => Number(`${item[1].replace(/\D/g, '')}.${item[2] ?? 0}`) === price);
  if (!shown) return {};
  const header = document.querySelector('header')?.innerText ?? '';
  const region = header.split('\n').some(line => line.trim().toLocaleLowerCase('ru').startsWith(city.toLocaleLowerCase('ru')));
  const properties = [product.additionalProperty].flat().filter(Boolean);
  const spec = properties.find(item => /встроенн\p{L}* памят|накопител|storage/iu.test(item.name ?? ''));
  const version = properties.find(item => /верси|регион|version/iu.test(item.name ?? ''));
  const specifications = properties.map(item => `${item.name ?? ''} ${item.value ?? ''} ${item.unitText ?? ''}`).join(' ').slice(0, 4000);
  const brand = typeof product.brand === 'string' ? product.brand : product.brand?.name;
  return { title: product.name, price, region, memory: spec?.value, version: version?.value, brand, specifications, description: String(product.description ?? '').slice(0, 10000) };
}
