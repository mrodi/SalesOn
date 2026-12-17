const API_ORIGIN = 'https://mpstats.io';
const API_ROOT = '/api/analytics/v1/oz';
const clone = value => structuredClone(value);

export class SourceError extends Error {
  constructor(status, httpStatus = null, retryAfterSeconds = null) {
    super(status); this.name = 'SourceError'; this.status = status;
    this.httpStatus = httpStatus; this.retryAfterSeconds = retryAfterSeconds;
  }
  toJSON() { return { status: this.status, httpStatus: this.httpStatus, retryAfterSeconds: this.retryAfterSeconds }; }
}

function sku(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? '');
  return /^\d{1,15}$/.test(id) && BigInt(id) > 0n ? id : null;
}

export function ozonLink(value, expectedId) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['ozon.ru', 'www.ozon.ru'].includes(url.hostname)
      || url.username || url.password || url.port) return null;
    const id = url.pathname.match(/^\/product\/(?:[^/]*-)?(\d+)\/?$/)?.[1]
      || url.pathname.match(/^\/context\/detail\/id\/(\d+)\/?$/)?.[1];
    if (id !== expectedId) return null;
    url.search = ''; url.hash = '';
    return url.href;
  } catch { return null; }
}

function minorAmount(value, unit) {
  if (!['rubles', 'kopecks'].includes(unit)) return null;
  const amount = String(value ?? '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) return null;
  let minor;
  if (unit === 'kopecks') {
    if (amount.includes('.')) return null;
    minor = Number(amount);
  } else {
    const [whole, fraction = ''] = amount.split('.');
    minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  }
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function normalizeMpstatsCard(card, { expectedId, query, city = null, priceUnit = null,
  now = new Date().toISOString() } = {}) {
  const id = sku(card?.id);
  if (!id || id !== expectedId || typeof card?.name !== 'string' || !card.name.trim()) throw new SourceError('source_product_identity_mismatch');
  const link = ozonLink(card.link, id);
  const raw = value => (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string' ? value : null;
  const prices = ['price', 'final_price', 'ozon_card_price'].map(field => ({
    sourceField: `price.${field}`, rawAmount: raw(card.price?.[field]),
    amountMinor: minorAmount(card.price?.[field], priceUnit), currency: 'RUB',
    unit: priceUnit || 'unknown', unitConfirmedByCaller: Boolean(priceUnit),
    bankEligibilityVerified: false,
  }));
  const finalRaw = prices[1].rawAmount;
  const priceAvailable = /^\d+(?:\.\d{1,2})?$/.test(String(finalRaw ?? ''))
    && Number.isFinite(Number(finalRaw)) && Number(finalRaw) > 0 && Number(finalRaw) <= Number.MAX_SAFE_INTEGER;
  return {
    source: 'Ozon', provider: 'MPSTATS', query: query || null, sourceProductId: id,
    name: card.name.trim(), url: link, urlAndSkuConsistent: Boolean(link),
    seller: card.seller && typeof card.seller.name === 'string' ? { id: sku(card.seller.id), name: card.seller.name } : null,
    requestedCity: city, city: null, cityVerified: false,
    receivedAt: now, sourceUpdatedAtRaw: typeof card.updated === 'string' ? card.updated : null,
    sourceUpdatedAtTimezone: null, freshnessVerified: false, rawPrices: prices,
    variantVerified: false, paymentConditionsVerified: false, deliveryFeeMinor: null,
    purchaseTotalVerified: false, eligibleForRanking: false,
    priceAvailable, status: !link ? 'invalid_product_link' : !priceAvailable ? 'missing_final_price' : 'offer_candidate',
    validationIssues: [...(!link ? ['product_link_not_verified'] : []),
      ...(!priceAvailable ? ['final_price_not_available'] : []),
      ...(!priceUnit ? ['money_unit_not_confirmed'] : []),
      'requested_city_not_verified', 'exact_variant_not_verified', 'payment_conditions_not_verified', 'source_freshness_not_verified'],
  };
}

export class OzonMpstatsClient {
  constructor({ token, fetchImpl = fetch, cacheTtlMs = 10 * 60000, priceUnit = null, now = () => Date.now() } = {}) {
    if (priceUnit && !['rubles', 'kopecks'].includes(priceUnit)) throw new SourceError('invalid_price_unit');
    if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) throw new SourceError('invalid_cache_duration');
    this.token = token; this.fetchImpl = fetchImpl; this.cacheTtlMs = cacheTtlMs;
    this.priceUnit = priceUnit || null; this.now = now; this.cache = new Map(); this.inFlight = new Map();
  }
  async request(path, { query = {}, body } = {}) {
    if (typeof this.token !== 'string' || !this.token.trim()) throw new SourceError('credentials_required');
    const url = new URL(`${API_ROOT}${path}`, API_ORIGIN);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response;
    try {
      response = await this.fetchImpl(url.href, { method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { 'X-Mpstats-TOKEN': this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    } catch { throw new SourceError('transport_error'); }
    const status = response.status;
    if (status === 202) throw new SourceError('source_pending', status);
    if (status === 401) throw new SourceError('credentials_rejected', status);
    if (status === 403) throw new SourceError('provider_access_denied', status);
    if (status === 429) {
      const retry = response.headers.get('retry-after');
      throw new SourceError('rate_limited', status, retry && /^\d+$/.test(retry) ? Number(retry) : null);
    }
    if (status < 200 || status >= 300) throw new SourceError('source_http_error', status);
    try { return await response.json(); } catch { throw new SourceError('invalid_source_response', status); }
  }
  async cached(key, operation) {
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > this.now()) return { ...clone(cached.value), servedFromCache: true };
    this.cache.delete(key);
    if (this.inFlight.has(key)) return { ...clone(await this.inFlight.get(key)), joinedExistingRequest: true };
    const promise = operation();
    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      if (!value.errors?.length) {
        // Bounded process-local prototype cache. A deployed multi-process service needs shared storage.
        if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, value: clone(value) });
      }
      return clone(value);
    } finally { this.inFlight.delete(key); }
  }
  async details(ids, { city, query = null, receivedAt }) {
    const offers = [], errors = [];
    let paused = false;
    // Sequential for the pilot: stop on authorization/rate limits without creating more requests.
    for (const id of ids) {
      if (paused) break;
      try {
        const card = await this.request(`/items/${id}/full`);
        const offer = normalizeMpstatsCard(card, { expectedId: id, query, city, priceUnit: this.priceUnit,
          now: new Date(this.now()).toISOString() });
        if (offer.status !== 'offer_candidate') errors.push({ sourceProductId: id, status: offer.status });
        else offers.push(offer);
      } catch (error) {
        const safe = error instanceof SourceError ? error.toJSON() : { status: 'invalid_source_response' };
        errors.push({ sourceProductId: id, ...safe });
        paused = ['credentials_required', 'credentials_rejected', 'provider_access_denied', 'rate_limited', 'source_pending', 'transport_error'].includes(safe.status)
          || safe.status === 'source_http_error' && safe.httpStatus >= 500;
      }
    }
    return { source: 'Ozon', provider: 'MPSTATS', requestedCity: city, cityVerified: false,
      query, receivedAt, completedAt: new Date(this.now()).toISOString(), offers, errors,
      pausedForAttention: paused, requestedIds: ids, servedFromCache: false, joinedExistingRequest: false,
      status: errors.length ? 'partial_or_failed' : offers.length ? 'offer_candidates_received' : 'no_candidates_received' };
  }
  async search(query, { city = null, limit = 5 } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 10) {
      throw new SourceError('invalid_search_request');
    }
    if (city !== null && (typeof city !== 'string' || !city.trim() || city.length > 80)) throw new SourceError('invalid_city');
    const clean = query.replace(/\s+/g, ' ').trim();
    return this.cached(JSON.stringify(['query', clean.toLowerCase(), city, limit, this.priceUnit]), async () => {
      const receivedAt = new Date(this.now()).toISOString();
      const result = await this.request('/items', { query: { keyword: clean },
        body: { startRow: 0, endRow: limit, filterModel: {}, sortModel: [] } });
      if (!Array.isArray(result?.data)) throw new SourceError('invalid_search_response');
      const ids = [...new Set(result.data.slice(0, limit).map(row => sku(row.id)).filter(Boolean))];
      if (result.data.length && !ids.length) throw new SourceError('invalid_search_response');
      const report = await this.details(ids, { city, query: clean, receivedAt });
      report.discovery = { limit, returnedCandidateIds: ids, reportedTotal: Number.isSafeInteger(result.total) ? result.total : null,
        fullMarketplaceCoverageVerified: false, exactQueryMatchVerified: false };
      return report;
    });
  }
  async readCards(values, { city = null } = {}) {
    if (!Array.isArray(values)) throw new SourceError('invalid_product_ids');
    if (city !== null && (typeof city !== 'string' || !city.trim() || city.length > 80)) throw new SourceError('invalid_city');
    const ids = [...new Set(values.map(sku))];
    if (!ids.length || ids.length > 10 || ids.some(id => !id)) throw new SourceError('invalid_product_ids');
    return this.cached(JSON.stringify(['ids', ids, city, this.priceUnit]), () => this.details(ids, {
      city, receivedAt: new Date(this.now()).toISOString() }));
  }
}
