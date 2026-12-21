import { catalog, productName, storageLabel, storageOptions, versions } from './catalog.mjs';
import { alarmPrefix, intervals, settingsOf, watchKey } from './monitor.mjs';
import { cardLink, groupOffers, marketplaces, matchesThreshold, ratingLabel } from './market.mjs';
import { historyKey, withHistory } from './history.mjs';
import { avitoGoodsSearchUrl, resaleOrigin, resaleSearchUrl, searchAvitoGoods, searchResale } from './resale.mjs';
import { disabledShops, disabledShopsKey, savedShops, shopPermission, shopsKey, shopSettings } from './shops.mjs';
import { telegramOrigin } from './telegram.mjs';
import { goodsRangeLabel, inGoodsPriceRange } from './goods.mjs';

const extensionVersion = document.querySelector('#extension-version');
const release = chrome.runtime.getManifest?.().version;
if (release) {
  extensionVersion.textContent = `· версия ${release}`;
  extensionVersion.hidden = false;
}

const form = document.querySelector('#scan');
const status = document.querySelector('#status');
const watchStatus = document.querySelector('#watch-status');
const platformList = document.querySelector('#platforms');
const coverage = document.querySelector('#market-coverage');
const results = document.querySelector('#market-results');
const resultsHeading = document.querySelector('#results-heading');
const run = document.querySelector('#run');
const watchButton = document.querySelector('#watch');
const cancelEdit = document.querySelector('#cancel-edit');
const offerGroups = document.querySelector('#offer-groups');
const otherOffers = document.querySelector('#other-offers');
const otherOffersCount = document.querySelector('#other-offers-count');
const otherOffersTable = document.querySelector('#other-offers-table');
const liveProgress = document.querySelector('#live-progress');
const shopForm = document.querySelector('#shop-form');
const shopStatus = document.querySelector('#shop-status');
const shopList = document.querySelector('#shop-list');
const list = document.querySelector('#watches');
const watchEmpty = document.querySelector('#watch-empty');
const telegramForm = document.querySelector('#telegram-form');
const telegramStatus = document.querySelector('#telegram-status');
const telegramEnabled = document.querySelector('#telegram-enabled');
const telegramPair = document.querySelector('#telegram-pair');
const preferencesKey = 'saleson-price-check-options';
const resaleButton = document.querySelector('#resale-search');
const resaleDetails = document.querySelector('#resale-details');
const resaleLink = document.querySelector('#resale-link');
const resaleStatus = document.querySelector('#resale-status');
const fields = form.elements;
let editId;
let manualPort;
let previousDisplay;
let currentDisplay;
let resaleResult;
let resaleSearch;
let shops = [];
let skipShops = new Set();

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const rub = value => value == null ? '—' : `${number.format(value)} ₽`;
const when = time => new Date(time).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const intervalLabel = minutes => minutes >= 60 ? `${minutes / 60} ч` : `${minutes} мин`;

function options(select, choices) {
  select.replaceChildren(...choices.map(([value, name]) => new Option(name, value)));
}

function toggleField(id, input, visible) {
  document.querySelector(id).hidden = !visible;
  input.disabled = !visible;
  input.required = visible;
}

function updateModels(chosen) {
  const brand = catalog.find(entry => entry.brand === fields.brand.value);
  options(fields.model, [...(brand?.models ?? []).map(name => [name, name]), ['custom', 'Другая модель']]);
  fields.model.value = brand?.models.includes(chosen) ? chosen : chosen ? 'custom' : fields.model.options[0].value;
  fields.modelText.value = fields.model.value === 'custom' ? chosen ?? '' : '';
  toggleField('#custom-brand', fields.brandText, !brand);
  toggleField('#custom-model', fields.modelText, fields.model.value === 'custom');
}

function populate(data = {}) {
  const product = data.product ?? { brand: '', model: '', storage: 0, version: 'any' };
  fields.brand.value = catalog.some(item => item.brand === product.brand) ? product.brand : 'custom';
  fields.brandText.value = fields.brand.value === 'custom' ? product.brand : '';
  updateModels(product.model);
  fields.storage.value = product.storage;
  fields.version.value = product.version;
  for (const [name, value] of Object.entries({ city: '', threshold: 50000, basis: 'phone', interval: 10 })) {
    fields[name].value = data[name] ?? value;
  }
  fields.minimumPrice.value = data.minimumPrice || '';
  fields.pins.value = (data.pins ?? []).join('\n');
  updatePinCount();
  showResale();
}

function updatePinCount() {
  const count = fields.pins.value.split('\n').filter(line => line.trim()).length;
  document.querySelector('#pin-count').textContent = count ? `(${count})` : '';
}

function readProduct() {
  return {
    brand: (fields.brand.value === 'custom' ? fields.brandText.value : fields.brand.value).trim(),
    model: (fields.model.value === 'custom' ? fields.modelText.value : fields.model.value).trim(),
    storage: Number(fields.storage.value), version: fields.version.value,
  };
}

function readForm() {
  return settingsOf({
    product: readProduct(),
    city: fields.city.value, minimumPrice: fields.minimumPrice.value, threshold: fields.threshold.value,
    basis: fields.basis.value, interval: fields.interval.value,
    pins: fields.pins.value,
  });
}

const incompleteSource = source => Boolean(source.blocked || source.error);

const ozonSellerStages = new Set([
  'Список других продавцов',
  'Список других продавцов не открылся',
  'Список продавцов открылся без предложений',
  'Доступ к списку других продавцов ограничен',
  'Поиск в магазине другого продавца',
]);

function visibleCoverage(sources = []) {
  return sources.map(source => {
    if (source.source !== 'Ozon' || !source.issues?.length) return source;
    const issues = source.issues.filter(({ stage }) => !ozonSellerStages.has(stage));
    return { ...source, issues, blocked: Math.max(0, (source.blocked ?? 0) - (source.issues.length - issues.length)) };
  });
}

function traceLine(entry) {
  const { stage, sku, requested, parent, rank, price, best, condition, reason, url, title } = entry;
  const parts = [stage, parent && 'из ' + parent, requested && requested !== sku && 'запрошен ' + requested,
    sku, entry.count != null && 'найдено ' + entry.count, rank && 'место ' + rank,
    entry.viaUrl && 'совпадение с учётом ссылки', entry.accepted && 'прошёл фильтр',
    entry.inStock && 'в наличии', best && rub(best), condition,
    price && price !== best && (best ? 'с другими банками ' : '') + rub(price), reason];
  return [parts.filter(Boolean).join(' · '), title, url].filter(Boolean).join('\n');
}

function coverageItem(source, checkedAt) {
  const item = document.createElement('li');
  if (incompleteSource(source)) item.classList.add('coverage-problem');
  if (source.searchUrl) {
    const search = document.createElement('a');
    search.textContent = source.source;
    search.href = source.searchUrl;
    search.target = '_blank';
    search.rel = 'noopener noreferrer';
    item.append(search);
  } else item.append(source.source);
  const time = source.checkedAt ?? checkedAt;
  const count = Number.isInteger(source.deals) ? ` · ниже порога: ${source.deals}` : '';
  const totals = `карточек: ${source.matched ?? 0}/${source.attempted}`;
  const detail = source.error ? `ошибка · ${source.error}` : `${totals}${count}`;
  item.append(` · ${detail}${source.blocked ? ` · пропущено этапов: ${source.blocked}` : ''}${time ? ` · ${when(time)}` : ''}`);
  if (source.issues?.length) {
    const list = document.createElement('ul');
    list.className = 'coverage-issues';
    for (const { stage, url } of source.issues) {
      const step = document.createElement('li');
      if (URL.canParse(url) && new URL(url).protocol === 'https:') {
        const page = document.createElement('a');
        page.href = url;
        page.target = '_blank';
        page.rel = 'noopener noreferrer';
        page.textContent = stage;
        page.title = url;
        step.append(page);
      } else step.textContent = stage;
      list.append(step);
    }
    item.append(list);
  }
  if (source.trace?.length) {
    const details = document.createElement('details');
    const title = document.createElement('summary');
    title.textContent = 'Путь артикулов Ozon';
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.placeholder = 'Фильтр по артикулу';
    filter.setAttribute('aria-label', filter.placeholder);
    const output = document.createElement('pre');
    output.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto;max-width:min(80vw,68rem)';
    const render = () => {
      const sku = filter.value.trim();
      const entries = source.trace.filter(entry => !sku || [entry.sku, entry.parent, entry.requested].includes(sku));
      output.textContent = entries.map(traceLine).join('\n\n') || 'Артикул не обнаружен в прочитанных данных.';
    };
    filter.addEventListener('input', render);
    details.addEventListener('toggle', () => { if (details.open) render(); });
    details.append(title, filter, output);
    item.append(details);
  }
  return item;
}

function renderHistory(row, basis) {
  if (!row.history?.length) return null;
  const details = document.createElement('details');
  details.className = 'price-history';
  const summary = document.createElement('summary');
  const delta = row.thresholdComparable && row.previousPrice != null ? row.sortPrice - row.previousPrice : null;
  summary.textContent = delta ? `${delta < 0 ? '−' : '+'}${rub(Math.abs(delta))}` : 'История цены';
  if (delta < 0) summary.className = 'lower-price';
  const points = document.createElement('ul');
  if (delta != null) points.title = `Предыдущая цена ${rub(row.previousPrice)}`;
  for (const point of row.history.toReversed()) {
    const value = point[basis] ?? point.phone;
    if (value == null) continue;
    const item = document.createElement('li');
    const phoneOnly = basis === 'total' && point.total == null;
    const estimate = basis === 'total' && !phoneOnly && point.estimate ? '≈' : '';
    item.textContent = `${when(point.at)} · ${estimate}${rub(value)}${phoneOnly ? ' за товар' : ''}`;
    points.append(item);
  }
  details.append(summary, points);
  return details;
}

async function send(type, parameters) {
  const result = await chrome.runtime.sendMessage({ type, ...parameters });
  if (!result || result.error) throw new Error(result?.error ?? 'Служба SalesOn не ответила.');
  return result.value;
}

function showResale() {
  const product = readProduct();
  const result = resaleResult?.key === JSON.stringify(product) ? resaleResult : null;
  const offers = result?.offers ?? [];
  const best = offers[0];
  const label = [productName(product).trim(), product.storage ? storageLabel(product.storage) : '',
    product.version === 'any' ? 'любая версия' : versions[product.version]].filter(Boolean).join(' · ');
  const price = document.querySelector('#resale-price');
  price.hidden = !best;
  price.textContent = best ? `Авито · от ${rub(best.price)}` : '';
  if (!resaleSearch) resaleButton.textContent = best ? 'Обновить' : 'Проверить Авито';
  resaleLink.href = resaleSearchUrl(product);
  const evidence = document.querySelector('#resale-evidence');
  const rejected = result?.rejections?.map(({ reason, count }) => `${reason} (${count})`).join(', ');
  evidence.textContent = result
    ? `${label}. Авито, ${when(result.checkedAt)}. Страниц выдачи: ${result.pages}. Карточек прочитано: ${result.checked} из ${result.candidates}. Подходит: ${offers.length}.${!offers.length && rejected ? ` Причины исключения — ${rejected}.` : ''}`
    : '';
  resaleDetails.hidden = !result;
  if (!result) resaleDetails.open = false;
  document.querySelector('#resale-details-label').textContent = offers.length ? 'Примеры объявлений' : 'Детали проверки';
  const examples = document.querySelector('#resale-examples');
  examples.replaceChildren(...offers.slice(0, 5).map(offer => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = offer.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = rub(offer.price);
    item.append(link, ` · ${[offer.place, offer.version ?? 'версия не подтверждена'].filter(Boolean).join(' · ')}`);
    return item;
  }));
  examples.hidden = !examples.childElementCount;
}

function resaleFeedback(text, showLink = false) {
  resaleStatus.textContent = text;
  resaleStatus.hidden = !text;
  resaleLink.hidden = !showLink;
}

resaleButton.addEventListener('click', async () => {
  if (resaleSearch) {
    resaleSearch.abort();
    return;
  }
  const product = readProduct();
  if (!product.brand || !product.model) {
    resaleFeedback('Укажите бренд и модель телефона.');
    return;
  }
  const controller = new AbortController();
  resaleSearch = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(70000)]);
  resaleButton.textContent = 'Отменить поиск';
  resaleResult = undefined;
  showResale();
  resaleFeedback('Ищу объявления на Авито…');
  try {
    if (!await chrome.permissions.request({ origins: [`${resaleOrigin}/*`, 'https://avito.ru/*'] })) throw new Error('Chrome не разрешил доступ к Авито.');
    const result = await searchResale(chrome, product, signal);
    resaleResult = { ...result, key: JSON.stringify(product) };
    showResale();
    resaleFeedback(!result.checked && result.candidates ? 'Не удалось прочитать карточки Авито.'
      : result.offers.length ? '' : 'Среди проверенных объявлений подходящих запечатанных телефонов нет.', !result.offers.length);
  } catch (error) {
    resaleFeedback(controller.signal.aborted ? 'Поиск отменён.'
      : signal.aborted ? 'Авито не ответило вовремя.' : error.message, !controller.signal.aborted);
  } finally {
    resaleSearch = undefined;
    resaleButton.textContent = resaleResult?.offers.length ? 'Обновить' : 'Проверить Авито';
  }
});

function display(view) {
  const { comparison, settings, live, notification } = view;
  if (currentDisplay !== view) {
    if (currentDisplay) {
      currentDisplay.showOthers = otherOffers.open;
      if (!currentDisplay.live) currentDisplay.showCoverage = coverage.open;
    }
    currentDisplay = view;
    otherOffers.open = view.showOthers ?? false;
    coverage.open = view.showCoverage ?? false;
  }
  offerGroups.replaceChildren();
  platformList.replaceChildren();
  const { matches, others } = groupOffers(comparison.rows);
  const basis = comparison.basis === 'phone' ? 'за телефон' : 'по известным расходам';
  document.querySelector('#results-title').textContent = notification ? 'Предложения из уведомления' : 'Проверенные карточки';
  const time = live ? 'проверка идёт' : when(comparison.checkedAt);
  const skipped = comparison.skippedPins ? ` Закреплённые карточки в выключенных магазинах: ${comparison.skippedPins}.` : '';
  const minimum = comparison.minimumPrice ? ` Телефон от ${rub(comparison.minimumPrice)}.` : '';
  document.querySelector('#summary').textContent = `${productName(settings.product)} · город поиска — ${settings.city} · ${time}. Ниже ${rub(comparison.threshold)} ${basis}.${minimum}${skipped}`;
  const reported = visibleCoverage(comparison.coverage);
  const incomplete = reported.filter(incompleteSource);
  coverage.hidden = live || !reported.length;
  if (!coverage.hidden) {
    if (view.showCoverage == null) {
      coverage.open = incomplete.length > 0;
      view.showCoverage = coverage.open;
    }
    coverage.querySelector('summary').textContent = incomplete.length ? 'Проверка по магазинам · есть пропуски' : 'Проверка по магазинам';
    const ordered = [...incomplete, ...reported.filter(source => !incompleteSource(source))];
    platformList.append(...ordered.map(source => coverageItem(source, comparison.checkedAt)));
  }
  renderGroup('Подходят под условия', matches, matches.length || live ? '' : 'Предложений в пределах порога пока нет.', comparison);
  otherOffers.hidden = !others.length;
  otherOffersCount.textContent = `· ${others.length}`;
  otherOffersTable.replaceChildren();
  if (others.length) otherOffersTable.append(renderOfferTable(others, comparison));
  results.hidden = false;
  resultsHeading.hidden = false;
}

function renderGroup(title, offers, note, comparison) {
  const group = document.createElement('div');
  group.className = 'offer-group';
  const heading = document.createElement('h3');
  heading.textContent = `${title} · ${offers.length}`;
  group.append(heading);
  if (note) {
    const text = document.createElement('p');
    text.textContent = note;
    group.append(text);
  }
  if (offers.length) group.append(renderOfferTable(offers, comparison));
  offerGroups.append(group);
}

function renderOfferPrice(cell, row, basis) {
  const phoneOnly = basis === 'phone';
  const chargePrefix = row.approximateDuty ? '≈' : row.duty == null || row.shipping == null ? '≥' : '';
  const total = `${chargePrefix}${rub(row.best.subtotal)}`;
  const phone = `${row.fromSellerList ? 'от ' : ''}${rub(row.best.price)}`;
  const hasCosts = !row.fromSellerList || row.duty != null;
  const price = document.createElement('strong');
  price.className = 'compared-price';
  price.textContent = phoneOnly || !hasCosts ? phone : total;
  const priceLine = document.createElement('div');
  priceLine.className = 'price-line';
  priceLine.append(price);
  const history = renderHistory(row, basis);
  if (history) priceLine.append(history);

  const wildberries = row.source === 'Wildberries' && !row.addedShop;
  const shipping = row.shipping == null ? wildberries ? 'уточнить в корзине' : 'не указана' : rub(row.shipping);
  const duty = row.duty == null ? row.fromSellerList ? 'уточнить у продавца' : 'не подтверждена' : `${row.approximateDuty ? '≈' : ''}${rub(row.duty)}`;
  const breakdown = document.createElement('div');
  breakdown.className = 'price-breakdown';
  for (const text of [
    hasCosts && (phoneOnly ? `С расходами ${total}` : `Телефон ${phone}`),
    `Пошлина ${duty}`,
    `Доставка ${shipping}`,
  ].filter(Boolean)) {
    const part = document.createElement('span');
    part.textContent = text;
    breakdown.append(part);
  }
  cell.append(priceLine, breakdown);
}

function renderOfferTable(offers, comparison) {
  const table = document.querySelector('#offer-table').content.cloneNode(true);
  const body = table.querySelector('tbody');
  for (const row of offers) {
    const tr = body.insertRow();
    tr.setAttribute('role', 'row');
    if (matchesThreshold(row)) tr.className = 'deal';
    const link = document.createElement('a');
    link.href = row.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = row.seller ? `${row.source} · ${row.seller}` : row.source;
    const retailer = tr.insertCell();
    retailer.className = 'offer-retailer';
    retailer.append(link);
    const rating = document.createElement('small');
    rating.className = 'seller-rating';
    rating.textContent = row.sellerRating ? `Продавец · ★ ${ratingLabel(row.sellerRating)}` : 'Рейтинг продавца не указан';
    if (!row.fromSellerList) retailer.append(rating);
    if (row.productRating) {
      const rating = document.createElement('small');
      rating.className = 'seller-rating';
      rating.textContent = `Товар · ${row.productRating.value == null ? '' : '★ '}${ratingLabel(row.productRating)}`;
      retailer.append(rating);
    }
    if (row.pinned) {
      const badge = document.createElement('small');
      badge.className = 'pinned-label';
      badge.textContent = 'Закреплена';
      retailer.append(badge);
    }
    const missing = row.missing.filter(label => !['доставка', 'город', 'пошлина'].includes(label));
    const terms = [
      row.best.condition,
      row.best.price < row.price && `обычная цена ${rub(row.price)}`,
      row.timeLeft && `до конца акции оставалось ${row.timeLeft}`,
      row.deliveryCity ? `город доставки — ${row.deliveryCity}` : row.pickupCityUnknown ? 'пункт выдачи без названия города' : '',
      missing.length && `уточнить: ${missing.join(', ')}`,
    ].filter(Boolean);
    const size = row.ram ? `${row.ram} / ${storageLabel(row.storage)}` : storageLabel(row.storage);
    const variant = tr.insertCell();
    variant.className = 'offer-variant';
    variant.textContent = `${row.version ?? '?'} · ${size}`;
    const price = tr.insertCell();
    price.className = 'offer-price';
    renderOfferPrice(price, row, comparison.basis);
    const conditions = tr.insertCell();
    conditions.className = 'offer-conditions';
    conditions.textContent = terms.join(' · ') || '—';
    for (const cell of tr.cells) cell.setAttribute('role', 'cell');
  }
  return table;
}

function clearEdit() {
  editId = undefined;
  watchButton.textContent = 'Отслеживать';
  cancelEdit.hidden = true;
}

function action(label, callback, feedback = watchStatus) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await callback(); } catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  });
  return button;
}

function watchPopover(trigger, id, className) {
  const popup = document.createElement('div');
  popup.id = id;
  popup.className = className;
  popup.setAttribute('popover', 'auto');
  trigger.setAttribute('popovertarget', id);
  return popup;
}

function appendWatchIssue(row, watch) {
  const last = watch.lastRun;
  const alerts = [last?.error, last?.notificationError, last?.telegramError && `Telegram · ${last.telegramError}`].filter(Boolean);
  const incomplete = visibleCoverage(last?.coverage).filter(incompleteSource);
  const missingDetails = last?.limited && !last.coverage?.length;
  if (!alerts.length && !missingDetails && !incomplete.length) return;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'watch-issue';
  const names = incomplete.map(source => source.source).filter(Boolean).join(', ');
  trigger.textContent = last.error ? 'Ошибка проверки' : missingDetails || incomplete.length
    ? `Проверка неполная${names ? ` · ${names}` : ''}` : 'Ошибка уведомлений';
  const popup = watchPopover(trigger, `watch-issue-${watch.id}`, 'watch-issue-panel');
  popup.setAttribute('aria-label', trigger.textContent);
  const time = document.createElement('p');
  time.textContent = `Последняя проверка · ${when(last.checkedAt)}`;
  popup.append(time);
  for (const alert of alerts) {
    const message = document.createElement('p');
    message.textContent = alert;
    popup.append(message);
  }
  if (incomplete.length) {
    const coverage = document.createElement('ul');
    coverage.className = 'coverage-list';
    coverage.append(...incomplete.map(source => coverageItem(source, last.checkedAt)));
    popup.append(coverage);
  } else if (missingDetails) {
    const message = document.createElement('p');
    message.textContent = 'Детали пропусков в этой проверке не сохранились.';
    popup.append(message);
  }
  row.append(trigger, popup);
}

function renderWatch(watch) {
  const { product, minimumPrice, threshold, basis, city } = watch.settings;
  const goods = watch.settings.kind === 'goods';
  const item = document.createElement('li');
  item.dataset.watchId = watch.id;
  const title = goods ? (watch.lastResult?.rows[0]?.title && cardLink(watch.settings.query)
    ? watch.lastResult.rows[0].title : watch.settings.query)
    : [productName(product), product.storage && storageLabel(product.storage), product.version !== 'any' && versions[product.version]].filter(Boolean).join(' · ');
  const feedback = goods ? goodsStatus : watchStatus;
  const hasAlert = Boolean(watch.lastAlert?.results);
  const name = watch.lastResult || hasAlert ? action(title, () => showWatchResults(watch, !watch.lastResult), feedback) : document.createElement('strong');
  name.className = 'watch-name';
  name.textContent = title;
  name.title = city;
  if (watch.lastResult) name.setAttribute('aria-label', `${title} · Последний результат`);

  const menuButton = document.createElement('button');
  menuButton.type = 'button';
  menuButton.className = 'watch-menu-button';
  menuButton.textContent = '⋯';
  menuButton.setAttribute('aria-label', `Действия для ${title}`);
  const menu = watchPopover(menuButton, `watch-menu-${watch.id}`, 'watch-menu');
  function menuAction(label, callback) {
    return action(label, () => {
      menu.hidePopover();
      return callback();
    }, feedback);
  }
  menu.append(menuAction('Изменить', () => {
    if (goods) {
      if (goodsPort) throw new Error('Сначала завершите текущий поиск.');
      populateGoodsWatch(watch.settings, watch.id);
      goodsMin.focus();
      return;
    }
    editId = watch.id;
    populate(watch.settings);
    watchButton.textContent = 'Сохранить отслеживание';
    cancelEdit.hidden = false;
    fields.threshold.focus();
  }), menuAction(watch.enabled ? 'Поставить на паузу' : 'Возобновить', () => send('toggle', { id: watch.id })));
  if (hasAlert && watch.lastResult) menu.append(menuAction('Из уведомления', () => showWatchResults(watch, true)));
  menu.append(menuAction('Удалить', async () => {
    await send('delete', { id: watch.id });
    if (editId === watch.id) clearEdit();
    if (goodsEditId === watch.id) clearGoodsEdit();
  }));

  const row = document.createElement('div');
  row.className = 'watch-meta';
  const target = document.createElement('span');
  if (goods) target.textContent = goodsRangeLabel(watch.settings, rub);
  else {
    const amount = document.createElement('strong');
    amount.textContent = rub(threshold);
    if (minimumPrice) target.append(`Телефон от ${rub(minimumPrice)} · `);
    target.append('Ниже ', amount, basis === 'phone' ? ' за телефон' : ' с расходами');
  }
  const next = document.createElement('span');
  next.className = 'watch-next';
  next.textContent = watch.enabled ? 'Ожидает расписания' : 'Пауза';
  if (watch.enabled) next.dataset.alarm = alarmPrefix + watch.id;
  row.append(target, next);
  appendWatchIssue(row, watch);
  item.append(name, menuButton, menu, row);
  return item;
}

const watchListSize = new ResizeObserver(() => {
  if (list.children.length <= 4) return;
  const firstRows = [...list.children].slice(0, 4);
  const height = firstRows.reduce((total, row) => total + row.getBoundingClientRect().height, 0);
  if (height) list.style.maxBlockSize = `${height}px`;
});

function renderWatches(watches) {
  const focused = document.activeElement?.closest('[data-watch-id]');
  const fromGoods = focused?.parentElement === goodsWatches;
  const focusedName = document.activeElement?.matches('button.watch-name');
  const phones = watches.filter(watch => watch.settings.kind !== 'goods').map(renderWatch);
  const goods = watches.filter(watch => watch.settings.kind === 'goods').map(renderWatch);
  watchListSize.disconnect();
  list.style.removeProperty('max-block-size');
  list.replaceChildren(...phones);
  if (phones.length > 4) for (const item of phones.slice(0, 4)) watchListSize.observe(item);
  goodsWatches.replaceChildren(...goods);
  watchEmpty.hidden = Boolean(phones.length);
  document.querySelector('#goods-monitor').hidden = !goods.length;
  if (focused) {
    const replacement = (fromGoods ? goods : phones).find(item => item.dataset.watchId === focused.dataset.watchId);
    const control = replacement?.querySelector(focusedName ? 'button.watch-name' : '.watch-menu-button') ?? (fromGoods ? goodsRun : watchButton);
    control.focus({ preventScroll: true });
  }
  refreshNextChecks().catch(console.error);
}

async function refreshNextChecks() {
  const alarms = new Map((await chrome.alarms.getAll()).map(alarm => [alarm.name, alarm.scheduledTime]));
  const today = new Date().toDateString();
  for (const node of document.querySelectorAll('#watches [data-alarm], #goods-watches [data-alarm]')) {
    const next = alarms.get(node.dataset.alarm);
    const date = new Date(next);
    node.textContent = !next ? 'Ожидает расписания' : date.toDateString() === today ? `Следующая в ${clock.format(date)}` : `Следующая · ${when(date)}`;
  }
}

async function showWatchResults(watch, notification = false) {
  const snapshot = notification ? watch?.lastAlert?.results : watch?.lastResult;
  if (!snapshot) {
    status.textContent = 'Для этого уведомления список ещё не сохранён.';
    return;
  }
  const settings = { ...watch.settings };
  if (settings.kind === 'goods') {
    if (goodsPort) throw new Error('Сначала завершите текущий поиск.');
    populateGoodsWatch(settings);
    displayGoods(snapshot);
    goodsStatus.textContent = `Проверено ${when(snapshot.checkedAt)}.`;
    goodsResults.scrollIntoView();
    return;
  }
  const saved = (await chrome.storage.local.get(historyKey))[historyKey] ?? {};
  const comparison = withHistory(snapshot, saved, settings, notification);
  previousDisplay = { comparison, settings, notification };
  display(previousDisplay);
  document.querySelector('#results-title').scrollIntoView();
}

function renderShops() {
  shopList.replaceChildren();
  for (const source of [...marketplaces, ...shops]) {
    const item = document.createElement('li');
    const label = document.createElement('label');
    label.className = 'shop-choice';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.shopId = source.id;
    input.addEventListener('change', async () => {
      input.disabled = true;
      shopStatus.textContent = '';
      try { await send('shop-toggle', { id: source.id, enabled: input.checked }); }
      catch (error) { shopStatus.textContent = error.message; input.checked = !skipShops.has(source.id); }
      finally { input.disabled = false; }
    });
    label.append(input, source.name);
    item.append(label);
    if (source.site) {
      const remove = action('Убрать', () => send('shop-delete', { id: source.id }), shopStatus);
      remove.setAttribute('aria-label', `Убрать ${source.name}`);
      label.title = source.site;
      item.append(remove);
    }
    shopList.append(item);
  }
  renderShopSelection();
}

function renderShopSelection() {
  const active = [...marketplaces, ...shops].filter(source => !skipShops.has(source.id)).length;
  for (const count of document.querySelectorAll('.shop-selection')) count.textContent = `${active} из ${marketplaces.length + shops.length}`;
  for (const input of shopList.querySelectorAll('input[data-shop-id]')) input.checked = !skipShops.has(input.dataset.shopId);
}

options(fields.brand, [...catalog.map(item => [item.brand, item.brand]), ['custom', 'Другой бренд']]);
options(fields.storage, storageOptions.map(size => [size, storageLabel(size)]));
options(fields.version, Object.entries(versions));
options(fields.interval, intervals.map(size => [size, intervalLabel(size)]));
try { populate(JSON.parse(localStorage.getItem(preferencesKey) ?? '{}')); } catch { populate(); }
fields.brand.addEventListener('change', () => updateModels());
fields.model.addEventListener('change', () => toggleField('#custom-model', fields.modelText, fields.model.value === 'custom'));
form.addEventListener('change', event => {
  if (['brand', 'model', 'brandText', 'modelText', 'storage', 'version'].includes(event.target.name)) {
    resaleSearch?.abort();
    showResale();
    resaleFeedback('');
  }
});
fields.pins.addEventListener('input', updatePinCount);
fields.city.addEventListener('invalid', () => { document.querySelector('#additional-filters').open = true; });
cancelEdit.addEventListener('click', clearEdit);

function scanButton(active) {
  run.textContent = active ? 'Отменить проверку' : 'Проверить сейчас';
  run.classList.toggle('cancel-scan', active);
  liveProgress.hidden = !active;
}

function finishManual(port) {
  if (manualPort !== port) return;
  manualPort = undefined;
  port.disconnect();
  scanButton(false);
}

function startOrStop() {
  if (manualPort) {
    finishManual(manualPort);
    status.textContent = 'Проверка отменена.';
    if (previousDisplay) display(previousDisplay);
    else {
      results.hidden = true;
      resultsHeading.hidden = true;
    }
    return;
  }
  if (!form.reportValidity()) return;
  const activeShops = [...marketplaces, ...shops].filter(shop => !skipShops.has(shop.id));
  if (!activeShops.length) {
    status.textContent = 'Отметьте хотя бы один магазин для проверки.';
    document.querySelector('#shop-trigger').focus();
    return;
  }
  try {
    const settings = readForm();
    const view = { settings, live: true };
    localStorage.setItem(preferencesKey, JSON.stringify(settings));
    const port = chrome.runtime.connect({ name: 'manual-scan' });
    manualPort = port;
    scanButton(true);
    status.textContent = `В очереди: ${productName(settings.product)}.`;
    liveProgress.replaceChildren();
    const states = new Map(activeShops.map(shop => {
      const item = document.createElement('li');
      item.textContent = `${shop.name} · в очереди`;
      liveProgress.append(item);
      return [shop.name, item];
    }));
    port.onMessage.addListener(message => {
      if (manualPort !== port) return;
      if (message.type === 'progress') {
        status.textContent = `Проверяю ${productName(settings.product)}.`;
        const item = states.get(message.source);
        if (item) item.textContent = `${message.source} · ${message.detail}`;
      } else if (message.type === 'partial') {
        view.comparison = message.value;
        display(view);
      } else {
        finishManual(port);
        if (message.type === 'error') {
          status.textContent = message.message;
          return;
        }
        view.comparison = message.value;
        view.live = false;
        previousDisplay = view;
        display(view);
        status.textContent = `Проверка завершена. ${when(message.value.checkedAt)}.`;
      }
    });
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError?.message;
      if (manualPort !== port) return;
      manualPort = undefined;
      scanButton(false);
      status.textContent = error || 'Соединение с проверкой прервалось.';
    });
    port.postMessage({ settings });
  } catch (error) {
    if (manualPort) finishManual(manualPort);
    status.textContent = error.message;
  }
}

run.addEventListener('click', event => {
  if (!manualPort) return;
  event.preventDefault();
  startOrStop();
});
form.addEventListener('submit', event => { event.preventDefault(); startOrStop(); });

const catalogTabs = [...document.querySelectorAll('.catalog-tabs [role="tab"]')];
function showCatalogTab(selected) {
  const chooser = document.querySelector('#shop-options');
  if (chooser.matches(':popover-open')) chooser.hidePopover();
  for (const tab of catalogTabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
}
for (const tab of catalogTabs) {
  tab.addEventListener('click', () => showCatalogTab(tab));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = catalogTabs.indexOf(tab);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? catalogTabs.length - 1
      : (current + (event.key === 'ArrowLeft' ? -1 : 1) + catalogTabs.length) % catalogTabs.length;
    showCatalogTab(catalogTabs[index]);
    catalogTabs[index].focus();
  });
}

const goodsForm = document.querySelector('#goods-search');
const goodsQuery = document.querySelector('#goods-query');
const goodsMin = document.querySelector('#goods-min-price');
const goodsMax = document.querySelector('#goods-max-price');
const goodsPriceError = document.querySelector('#goods-price-error');
const goodsResetPrice = document.querySelector('#goods-reset-price');
const goodsRun = document.querySelector('#goods-run');
const goodsWatch = document.querySelector('#goods-watch');
const goodsInterval = document.querySelector('#goods-interval');
const goodsIntervalField = document.querySelector('#goods-interval-field');
const goodsCancelEdit = document.querySelector('#goods-cancel-edit');
const goodsWatches = document.querySelector('#goods-watches');
const goodsStatus = document.querySelector('#goods-status');
const goodsProgress = document.querySelector('#goods-progress');
const goodsResults = document.querySelector('#goods-results');
const goodsRows = document.querySelector('#goods-rows');
const goodsCoverage = document.querySelector('#goods-coverage');
const goodsPreferencesKey = 'saleson-goods-query';
let goodsPort;
let goodsDisplay;
let goodsEditId;
options(goodsInterval, intervals.map(size => [size, intervalLabel(size)]));
goodsInterval.value = '10';
goodsQuery.value = localStorage.getItem(goodsPreferencesKey) ?? '';

function updateGoodsActions() {
  goodsIntervalField.hidden = !goodsWatch.checked;
  goodsRun.textContent = goodsPort ? 'Отменить поиск' : goodsEditId ? 'Сохранить отслеживание'
    : goodsWatch.checked ? 'Начать отслеживание' : 'Найти цены';
}

function clearGoodsEdit() {
  goodsEditId = undefined;
  goodsWatch.checked = false;
  goodsWatch.disabled = false;
  goodsCancelEdit.hidden = true;
  updateGoodsActions();
}

function populateGoodsWatch(settings, id) {
  showCatalogTab(document.querySelector('#goods-tab'));
  goodsQuery.value = settings.query;
  goodsMin.value = settings.minimumPrice ?? '';
  goodsMax.value = settings.maximumPrice ?? '';
  goodsInterval.value = String(settings.interval);
  goodsEditId = id;
  goodsWatch.checked = Boolean(id);
  goodsWatch.disabled = Boolean(id);
  goodsCancelEdit.hidden = !id;
  updateGoodsActions();
  updateGoodsPrices();
}

goodsWatch.addEventListener('change', updateGoodsActions);
goodsCancelEdit.addEventListener('click', clearGoodsEdit);

function goodsPriceRange() {
  return {
    minimumPrice: goodsMin.value === '' ? null : goodsMin.valueAsNumber,
    maximumPrice: goodsMax.value === '' ? null : goodsMax.valueAsNumber,
  };
}

function updateGoodsPrices() {
  const { minimumPrice, maximumPrice } = goodsPriceRange();
  goodsMax.setCustomValidity('');
  const reversed = minimumPrice != null && maximumPrice != null && minimumPrice > maximumPrice;
  if (reversed) goodsMax.setCustomValidity('Максимальная цена должна быть не ниже минимальной.');
  const invalid = [goodsMin, goodsMax].find(input => !input.validity.valid);
  goodsPriceError.textContent = invalid?.validationMessage ?? '';
  if (!invalid) {
    for (const input of [goodsMin, goodsMax]) localStorage.setItem(input.id, input.value);
  }
  if (goodsDisplay) renderGoodsRows();
}

for (const input of [goodsMin, goodsMax]) {
  input.value = localStorage.getItem(input.id) ?? '';
  input.addEventListener('input', updateGoodsPrices);
}
updateGoodsPrices();
goodsResetPrice.addEventListener('click', () => {
  goodsMin.value = goodsMax.value = '';
  updateGoodsPrices();
  goodsMin.focus();
});

function renderGoodsRows() {
  const { query, rows: all } = goodsDisplay;
  const range = goodsPriceRange();
  const filtered = range.minimumPrice != null || range.maximumPrice != null;
  const invalid = !goodsMin.validity.valid || !goodsMax.validity.valid;
  const rows = invalid ? [] : all.filter(offer => inGoodsPriceRange(offer.best.price, range));
  goodsResetPrice.hidden = !filtered && !invalid;
  goodsRows.replaceChildren();
  for (const offer of rows) {
    const row = goodsRows.insertRow();
    row.setAttribute('role', 'row');
    const product = row.insertCell();
    product.className = 'offer-retailer';
    const link = document.createElement('a');
    link.href = offer.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = offer.title;
    const store = document.createElement('small');
    store.className = 'seller-rating';
    store.textContent = [offer.source, offer.seller].filter(Boolean).join(' · ');
    product.append(link, store);
    const price = document.createElement('strong');
    price.className = 'compared-price';
    price.textContent = rub(offer.best.price);
    row.insertCell().append(price);
    const terms = [offer.best.condition, offer.best.price < offer.price && `${offer.best.condition === 'С банками Ozon' ? 'С другими банками' : 'Обычная цена'} ${rub(offer.price)}`,
      offer.deliveryCity && 'Доставка в ' + offer.deliveryCity,
      offer.duty != null && `Пошлина ${offer.approximateDuty ? '≈' : ''}${rub(offer.duty)}`,
      offer.shipping != null && `Доставка ${rub(offer.shipping)}`];
    const conditions = row.insertCell();
    conditions.className = 'offer-conditions';
    conditions.textContent = terms.filter(Boolean).join(' · ') || '—';
    for (const cell of row.cells) cell.setAttribute('role', 'cell');
  }
  goodsRows.closest('table').hidden = !rows.length;
  const summary = document.querySelector('#goods-summary');
  if (invalid) summary.textContent = 'Проверьте границы цены.';
  else if (!all.length) summary.textContent = `По запросу «${query}» совпадений с подтверждённой ценой нет.`;
  else if (filtered) summary.textContent = `«${query}» · в диапазоне ${rows.length} из ${all.length}`;
  else summary.textContent = `«${query}» · найдено ${all.length}`;
}

function displayGoods(value) {
  goodsDisplay = value;
  renderGoodsRows();
  const { coverage, checkedAt } = value;
  goodsCoverage.hidden = !coverage.length;
  document.querySelector('#goods-platforms').replaceChildren(...coverage.map(source => coverageItem(source, checkedAt)));
  goodsResults.hidden = false;
}

function finishGoods() {
  const port = goodsPort;
  goodsPort = undefined;
  port?.disconnect();
  updateGoodsActions();
  goodsRun.classList.remove('cancel-scan');
  goodsProgress.hidden = true;
}

goodsRun.addEventListener('click', event => {
  if (!goodsPort) return;
  event.preventDefault();
  finishGoods();
  goodsStatus.textContent = 'Поиск отменён.';
});

const goodsAvitoButton = document.querySelector('#goods-avito');
const goodsAvitoResults = document.querySelector('#goods-avito-results');
const goodsAvitoStatus = document.querySelector('#goods-avito-status');
const goodsAvitoRows = document.querySelector('#goods-avito-rows');
const goodsAvitoLink = document.querySelector('#goods-avito-link');
let goodsAvitoSearch;

function showAvitoGoods(offers) {
  goodsAvitoRows.replaceChildren();
  for (const offer of offers) {
    const row = goodsAvitoRows.insertRow();
    row.setAttribute('role', 'row');
    const product = row.insertCell();
    const link = document.createElement('a');
    link.href = offer.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = offer.title;
    product.append(link);
    if (offer.place) {
      const location = document.createElement('small');
      location.className = 'seller-rating';
      location.textContent = offer.place;
      product.append(location);
    }
    const price = document.createElement('strong');
    price.className = 'compared-price';
    price.textContent = rub(offer.price);
    row.insertCell().append(price);
    row.insertCell().textContent = offer.condition;
    for (const cell of row.cells) cell.setAttribute('role', 'cell');
  }
  goodsAvitoRows.closest('table').hidden = !offers.length;
}

goodsAvitoButton.addEventListener('click', async () => {
  if (goodsAvitoSearch) {
    goodsAvitoSearch.abort();
    return;
  }
  if (!goodsForm.reportValidity()) return;
  const settings = { query: goodsQuery.value.trim(), ...goodsPriceRange() };
  let url;
  try { url = avitoGoodsSearchUrl(settings.query, settings); }
  catch (error) { goodsStatus.textContent = error.message; return; }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(85000)]);
  goodsAvitoSearch = controller;
  goodsAvitoButton.textContent = 'Отменить поиск на Авито';
  goodsAvitoResults.hidden = false;
  goodsAvitoStatus.textContent = `Ищу «${settings.query}» на Авито…`;
  goodsAvitoLink.href = url;
  goodsAvitoLink.hidden = true;
  showAvitoGoods([]);
  const found = [];
  try {
    if (!await chrome.permissions.request({ origins: [`${resaleOrigin}/*`, 'https://avito.ru/*'] })) {
      throw new Error('Chrome не разрешил доступ к Авито.');
    }
    signal.throwIfAborted();
    const result = await searchAvitoGoods(chrome, url, settings, signal, offer => {
      found.push(offer);
      showAvitoGoods(found.sort((a, b) => a.price - b.price));
    });
    goodsAvitoStatus.textContent = result.offers.length ? `«${settings.query}» · найдено ${result.offers.length}`
      : !result.checked && result.candidates ? 'Не удалось прочитать карточки Авито.'
        : 'Новых товаров и б/у в состоянии нового не найдено.';
    goodsAvitoLink.hidden = Boolean(result.offers.length);
  } catch (error) {
    goodsAvitoStatus.textContent = controller.signal.aborted ? 'Поиск на Авито отменён.'
      : signal.aborted ? 'Авито не ответило вовремя.' : error.message;
    goodsAvitoLink.hidden = controller.signal.aborted;
  } finally {
    goodsAvitoSearch = undefined;
    goodsAvitoButton.textContent = 'Найти на Авито';
  }
});

goodsForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (goodsPort || goodsRun.disabled) return;
  const query = goodsQuery.value.trim();
  const direct = cardLink(query);
  const active = direct ? [direct.source] : [...marketplaces, ...shops].filter(source => !skipShops.has(source.id));
  if (!active.length) {
    goodsStatus.textContent = 'Отметь хотя бы один магазин для проверки.';
    document.querySelector('#goods-shop-trigger').focus();
    return;
  }
  const settings = { query, city: fields.city.value.trim(), ...goodsPriceRange() };
  if (goodsWatch.checked) {
    goodsRun.disabled = true;
    try {
      await send('save', { settings: { ...settings, kind: 'goods', interval: Number(goodsInterval.value) }, id: goodsEditId });
      localStorage.setItem(goodsPreferencesKey, query);
      clearGoodsEdit();
      goodsStatus.textContent = 'Отслеживание включено. Первая проверка в очереди.';
    } catch (error) {
      goodsStatus.textContent = error.message;
    } finally { goodsRun.disabled = false; }
    return;
  }
  try {
    const port = chrome.runtime.connect({ name: 'goods-scan' });
    goodsPort = port;
    localStorage.setItem(goodsPreferencesKey, query);
    updateGoodsActions();
    goodsRun.classList.add('cancel-scan');
    goodsStatus.textContent = 'Поиск в очереди.';
    goodsDisplay = undefined;
    goodsResults.hidden = true;
    goodsProgress.hidden = false;
    const states = new Map(active.map(shop => {
      const item = document.createElement('li');
      item.textContent = `${shop.name} · в очереди`;
      return [shop.name, item];
    }));
    goodsProgress.replaceChildren(...states.values());
    port.onMessage.addListener(message => {
      if (goodsPort !== port) return;
      if (message.type === 'progress') {
        goodsStatus.textContent = 'Проверяю предложения.';
        const item = states.get(message.source);
        if (item) item.textContent = `${message.source} · ${message.detail}`;
      } else if (message.type === 'partial') {
        displayGoods(message.value);
      } else {
        finishGoods();
        goodsStatus.textContent = message.type === 'error' ? message.message : `Поиск завершён. ${when(message.value.checkedAt)}.`;
        if (message.type === 'result') displayGoods(message.value);
      }
    });
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError?.message;
      if (goodsPort !== port) return;
      finishGoods();
      goodsStatus.textContent = error || 'Соединение с проверкой прервалось.';
    });
    port.postMessage({ settings });
  } catch (error) {
    finishGoods();
    goodsStatus.textContent = error.message;
  }
});

watchButton.addEventListener('click', async () => {
  if (!form.reportValidity()) return;
  watchButton.disabled = true;
  try {
    const settings = readForm();
    localStorage.setItem(preferencesKey, JSON.stringify(settings));
    await send('save', { settings, id: editId });
    await refreshNextChecks();
    clearEdit();
    watchStatus.textContent = 'Отслеживание включено. Первая проверка поставлена в очередь.';
  } catch (error) {
    watchStatus.textContent = error.message;
  } finally {
    watchButton.disabled = false;
  }
});

function showTelegram(item) {
  telegramForm.hidden = Boolean(item);
  document.querySelector('#telegram-connected').hidden = !item;
  telegramEnabled.checked = Boolean(item?.enabled);
  const badge = document.querySelector('#telegram-badge');
  badge.textContent = !item ? 'Подключить' : item.enabled ? 'Подключён' : 'На паузе';
  badge.title = item?.username ? `@${item.username}` : '';
}

async function telegramAction(control, callback) {
  control.disabled = true;
  telegramStatus.textContent = '';
  try { await callback(); } catch (error) { telegramStatus.textContent = error.message; }
  finally { control.disabled = false; }
}

telegramForm.addEventListener('submit', event => {
  event.preventDefault();
  const { token } = telegramForm.elements;
  telegramAction(event.submitter ?? telegramForm.querySelector('button'), async () => {
    telegramPair.hidden = true;
    if (!await chrome.permissions.request({ origins: [telegramOrigin] })) throw new Error('Chrome не разрешил доступ к Telegram.');
    const pairing = await send('telegram-prepare', { token: token.value });
    token.value = '';
    document.querySelector('#telegram-link').href = pairing.url;
    telegramPair.hidden = false;
    telegramStatus.textContent = 'Ссылка действует 15 минут.';
  });
});

document.querySelector('#telegram-connect').addEventListener('click', event => telegramAction(event.currentTarget, async () => {
  showTelegram(await send('telegram-connect'));
  telegramPair.hidden = true;
  telegramStatus.textContent = 'Подключено. Можно отправить тест.';
}));
telegramEnabled.addEventListener('change', () => telegramAction(telegramEnabled, async () => {
  const enabled = telegramEnabled.checked;
  try { showTelegram(await send('telegram-toggle', { enabled })); }
  catch (error) { telegramEnabled.checked = !enabled; throw error; }
}));
document.querySelector('#telegram-test').addEventListener('click', event => telegramAction(event.currentTarget, async () => {
  await send('telegram-test');
  telegramStatus.textContent = 'Тестовое сообщение отправлено.';
}));
document.querySelector('#telegram-disconnect').addEventListener('click', event => telegramAction(event.currentTarget, async () => {
  showTelegram(await send('telegram-disconnect'));
  telegramStatus.textContent = 'Бот отключён.';
}));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[watchKey]) renderWatches(changes[watchKey].newValue ?? []);
  if (area === 'local' && changes[shopsKey]) {
    shops = changes[shopsKey].newValue ?? [];
    renderShops();
  }
  if (area === 'local' && changes[disabledShopsKey]) {
    skipShops = new Set(changes[disabledShopsKey].newValue ?? []);
    renderShopSelection();
  }
});

shopForm.addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(shopForm);
  const submit = event.submitter ?? shopForm.querySelector('button');
  submit.disabled = true;
  try {
    const shop = shopSettings({ site: data.get('site'), name: data.get('shopName'), template: data.get('searchTemplate') });
    if (marketplaces.some(source => source.host.replace(/^www\./, '') === shop.id.replace(/^www\./, ''))) throw new Error('Этот магазин уже есть в списке.');
    if (!await chrome.permissions.request({ origins: [shopPermission(shop)] })) throw new Error('Chrome не разрешил доступ к сайту.');
    await send('shop-save', { shop });
    shopForm.reset();
    document.querySelector('#shop-add').open = false;
    document.querySelector('#shop-add summary').focus();
    shopStatus.textContent = `${shop.name} добавлен.`;
  } catch (error) { shopStatus.textContent = error.message; }
  finally { submit.disabled = false; }
});

const initialWatches = (await chrome.storage.local.get(watchKey))[watchKey] ?? [];
renderWatches(initialWatches);
setInterval(() => refreshNextChecks().catch(console.error), 30000);
send('telegram-status').then(showTelegram, error => { telegramStatus.textContent = error.message; });
[shops, skipShops] = await Promise.all([savedShops(), disabledShops()]);
renderShops();
const watchId = new URL(location.href).searchParams.get('watch');
if (watchId) await showWatchResults(initialWatches.find(item => item.id === watchId), true);
