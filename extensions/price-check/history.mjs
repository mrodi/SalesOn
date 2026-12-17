import { assessThreshold, groupOffers, matchesPhoneOffer, offerRowKey, withOzonSellerRows } from './market.mjs';

export const historyKey = 'saleson-price-history';

export function productKey(settings) {
  const { brand, model, storage, version } = settings.product;
  return JSON.stringify([brand.toLowerCase(), model.toLowerCase(), storage, version, settings.city.toLowerCase()]);
}

export function recordPrices(history, scope, output) {
  const { checkedAt } = output;
  const cards = new Map((history[scope]?.cards ?? []).map(card => [card.key, card]));
  const rows = output.rows.map(row => {
    const key = offerRowKey(row);
    const prior = cards.get(key);
    const point = {
      at: checkedAt, phone: row.best.price,
      total: row.duty != null && row.shipping != null ? row.best.subtotal : null,
      estimate: Boolean(row.approximateDuty && row.shipping != null),
    };
    const points = prior?.points ?? [];
    const recent = points.at(-1);
    const changed = !recent || point.phone !== recent.phone || point.total !== recent.total || point.estimate !== recent.estimate;
    const next = changed ? [...points, point].slice(-20) : points;
    cards.set(key, { key, checkedAt, points: next });
    return { ...row, history: next, previousPrice: recent?.[output.basis] ?? null };
  });
  const recentCards = [...cards.values()].sort((a, b) => b.checkedAt - a.checkedAt).slice(0, 100);
  const scopes = { ...history, [scope]: { checkedAt, cards: recentCards } };
  const data = Object.fromEntries(Object.entries(scopes).sort((a, b) => b[1].checkedAt - a[1].checkedAt).slice(0, 30));
  return { data, output: { ...output, rows } };
}

export function withHistory(output, saved, settings, notification = false) {
  const cards = new Map((saved[productKey(settings)]?.cards ?? []).map(card => [card.key, card.points]));
  const basis = output.basis ?? settings.basis;
  const minimumPrice = output.minimumPrice ?? settings.minimumPrice ?? 0;
  const threshold = output.threshold ?? settings.threshold;
  const checked = output.rows.filter(row => !row.title || matchesPhoneOffer(row.title, settings.product))
    .map(({ needsPriceConfirmation, ...row }) => assessThreshold(row, basis, threshold));
  const listed = notification ? checked.filter(row => row.best.price >= minimumPrice)
    : withOzonSellerRows(checked, basis, threshold, minimumPrice);
  const rows = listed.map(row => ({
    ...row, history: cards.get(offerRowKey(row))?.filter(point => point.at <= output.checkedAt),
  }));
  const coverage = output.coverage?.map(source => ({ ...source, deals: groupOffers(rows.filter(row => row.source === source.source)).matches.length })) ?? [];
  return { ...output, minimumPrice, rows, coverage };
}
