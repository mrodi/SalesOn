import { readFile } from 'node:fs/promises';
import { makeComparison } from '../extensions/price-check/market.mjs';
import { storageLabel } from '../extensions/price-check/catalog.mjs';

const file = process.argv[2] ?? new URL('./fixtures/price-comparison.json', import.meta.url);
const input = JSON.parse(await readFile(file, 'utf8'));
const result = makeComparison(input.captures, input.city, input.threshold);
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const rub = value => value === null ? '—' : `${format.format(value)} ₽`;
const escape = item => String(item).replaceAll('|', '\\|').replaceAll('\n', ' ');

console.log(`# Сравнение цен · ${input.city}\n`);
console.log(`Порог ${rub(input.threshold)}. Для встроенного примера используются синтетические данные. Суммы с \`≥\` содержат только известные расходы, с \`≈\` — оценку пошлины площадки.\n`);
console.log('| Площадка | Версия | Телефон | Пошлина | Доставка | Сумма | Условия |');
console.log('|---|---|---:|---:|---:|---:|---|');
for (const row of result.rows) {
  const promo = row.promo ? `${row.promo.condition}: ${rub(row.promo.price)} за телефон, ${rub(row.promo.subtotal)} с указанными расходами` : null;
  const terms = [row.condition, promo, row.missing.length && `уточнить: ${row.missing.join(', ')}`].filter(Boolean);
  const total = `${!row.complete ? '≥' : row.approximateDuty ? '≈' : ''}${rub(row.subtotal)}`;
  const size = row.ram ? `${row.ram}/${row.storage}` : storageLabel(row.storage);
  const values = [`[${row.source}](${row.url})`, `${row.version ?? '?'} ${size}`, rub(row.price),
    `${row.approximateDuty ? '≈' : ''}${rub(row.duty)}`, rub(row.shipping), total, terms.join(', ') || '—'];
  console.log(`| ${values.map(escape).join(' | ')} |`);
}
console.log(`\nПодтверждённых сумм ниже порога: ${result.rows.filter(row => row.belowThreshold).length}.`);
