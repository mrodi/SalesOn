export const catalog = [
  { brand: 'vivo', aliases: ['виво'], models: ['X300', 'X300 Pro', 'X300 Ultra', 'X300 FE', 'X300s', 'X300 E', 'X500', 'X500 Pro', 'X500 Pro Max', 'X500 E'] },
  { brand: 'Samsung', aliases: ['самсунг'], models: ['Galaxy S26', 'Galaxy S26+', 'Galaxy S26 Ultra', 'Galaxy S25 Ultra', 'Galaxy A57 5G', 'Galaxy A56 5G'] },
  { brand: 'Apple', aliases: ['эпл', 'айфон'], models: ['iPhone 17', 'iPhone 17e', 'iPhone 17 Pro', 'iPhone 17 Pro Max', 'iPhone 18 Pro', 'iPhone 18 Pro Max'] },
  { brand: 'Xiaomi', aliases: ['сяоми', 'ксиаоми'], models: ['17', '17 Ultra', '17T', '17T Pro'] },
  { brand: 'Redmi', aliases: ['редми'], models: ['Note 15', 'Note 15 Pro', 'Note 15 Pro+', 'Note 17', 'Note 17 Pro'] },
  { brand: 'POCO', aliases: ['поко'], models: ['X8 Pro', 'X8 Pro Max', 'F8 Pro', 'F8 Ultra', 'F9 Pro', 'F9 Ultra'] },
  { brand: 'Google', models: ['Pixel 10', 'Pixel 10 Pro', 'Pixel 10 Pro XL', 'Pixel 11', 'Pixel 11 Pro', 'Pixel 11 Pro XL'] },
  { brand: 'OnePlus', models: ['15', '15R', '16'] },
  { brand: 'OPPO', aliases: ['оппо'], models: ['Find X9', 'Find X9 Pro', 'Find X9s Pro'] },
];

export const defaultProduct = { brand: 'vivo', model: 'X300 Pro', storage: 512, version: 'any' };
export const storageOptions = [0, 64, 128, 256, 512, 1024, 2048];
export const versions = { any: 'Любая', CN: 'Китайская (CN)', RU: 'Российская (Ростест)', Global: 'Глобальная' };
export const storageLabel = storage => !storage ? 'Любой' : storage >= 1024 ? `${storage / 1024} ТБ` : `${storage} ГБ`;
export const productName = product => `${product.brand} ${product.model}`;

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = text => text.trim().split(/\s+/u).map(escape).join('[\\s-]*');
const edge = '[\\p{L}\\p{N}]';

export function modelPattern(product) {
  const choices = [product.model];
  if (product.brand === 'Apple' && /^iPhone\s/u.test(product.model)) choices.push(product.model.replace(/^iPhone\s/u, 'Айфон '));
  if (product.brand === 'Samsung' && /^Galaxy\s/u.test(product.model)) {
    const short = product.model.replace(/^Galaxy\s/u, '');
    choices.push(`Samsung ${short}`, `Самсунг ${short}`);
  }
  if (product.brand === 'Samsung' && product.model.endsWith('+')) {
    choices.push(product.model.replace(/\+$/u, ' Plus'));
  }
  const suffix = '(?![\\p{L}\\p{N}+]|[\\s_-]+(?:pro|max|ultra|fe|lite|mini|plus|edge|neo|se|air|xl|turbo|e|s|r|t)\\b|\\s*\\+)';
  if (/^\d/u.test(product.model)) {
    if (/^\d+[rste]$/iu.test(product.model)) choices.push(product.model.replace(/(\d)([rste])$/iu, '$1 $2'));
    const aliases = catalog.find(entry => entry.brand === product.brand)?.aliases ?? [];
    const brand = [product.brand, ...aliases].map(words).join('|');
    const separator = '[\\s_-]+';
    const category = '(?:смартфон|телефон|мобильный\\s+телефон|smartphone)';
    const memory = '(?!\\s*(?:[/+]\\s*\\d|(?:гб|gb|гиг(?:а|абайт)?)(?!\\p{L})))';
    return `(?<!${edge})(?:${brand})(?:${separator}${category})?[\\s_-]*(?:${choices.map(words).join('|')})${suffix}${memory}`;
  }
  return `(?<!${edge})(?:${words(product.brand)}[\\s-]*)?(?:${choices.map(words).join('|')})${suffix}`;
}

export function matchesProduct(title, product) {
  const brands = catalog.find(entry => entry.brand === product.brand);
  const expected = [product.brand, ...(brands?.aliases ?? [])].map(words).join('|');
  const brand = new RegExp(`(?<!${edge})(?:${expected})(?!${edge})`, 'iu');
  if (!brands && !brand.test(title)) return false;
  if (!new RegExp(modelPattern(product), 'iu').test(title)) return false;
  const normalizedTitle = title.toLowerCase();
  const competing = catalog.some(item => item.brand !== product.brand && (item.brand !== 'Xiaomi' || !['POCO', 'Redmi'].includes(product.brand))
    && new RegExp(`(?<!${edge})${words(item.brand)}(?!${edge})`, 'iu').test(normalizedTitle));
  return !competing;
}
