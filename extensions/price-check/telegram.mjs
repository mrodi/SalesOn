import { productName, storageLabel } from './catalog.mjs';
import { cardLink, ratingLabel } from './market.mjs';
import { goodsRangeLabel } from './goods.mjs';

export const telegramOrigin = 'https://api.telegram.org/*';
const configKey = 'saleson-telegram';
const setupKey = 'saleson-telegram-setup';
const rub = value => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)} ₽`;
const escape = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function offerText(row, basis) {
  const known = row.duty != null && row.shipping != null;
  const total = `${row.approximateDuty ? '≈' : known ? '' : 'от '}${rub(row.best.subtotal)}`;
  const previous = row.previousPrice != null && row.previousPrice !== row.sortPrice ? row.previousPrice :
    row.history?.findLast(point => point[basis] != null && point[basis] !== row.sortPrice)?.[basis];
  const terms = [row.best.condition, previous != null && `было ${rub(previous)} ${basis === 'phone' ? 'за телефон' : 'с расходами'}`].filter(Boolean);
  const source = [row.source, row.seller].filter(Boolean).join(' · ');
  const score = row.sellerRating ? ` · ★ ${escape(ratingLabel(row.sellerRating))}` : '';
  const delivery = basis === 'total' && row.shipping == null ? ' · доставка уточняется' : '';
  const phone = `${row.fromSellerList ? 'от ' : ''}${rub(row.best.price)}`;
  const offer = `<a href="${escape(row.url)}">${escape(source)}</a>${score} · ${escape(row.version ?? 'версия ?')} · ${escape(phone)}${terms.length ? ` · ${escape(terms.join(' · '))}` : ''}`;
  return row.fromSellerList && row.duty == null ? offer : `${offer}\n${total} ${known ? 'с пошлиной и доставкой' : 'по известным расходам'}${delivery}`;
}

export function telegramDigest(settings, rows) {
  if (settings.kind === 'goods') {
    const name = cardLink(settings.query) ? rows[0]?.title ?? 'Товар' : settings.query;
    const label = [name, settings.city].filter(Boolean).join(' · ');
    const title = `${label}\nНайдено ${rows.length} · ${goodsRangeLabel(settings, rub)}`;
    const parts = rows.map(row => {
      const source = [row.source, row.seller].filter(Boolean).join(' · ');
      const details = [source, rub(row.best.price), row.best.condition].filter(Boolean).join(' · ');
      return `<a href="${escape(row.url)}">${escape(row.title)}</a>\n${escape(details)}`;
    });
    return { title, html: `<b>${escape(title)}</b>\n\n${parts.join('\n\n')}` };
  }
  const label = `${productName(settings.product)} · ${storageLabel(settings.product.storage)} · ${settings.city}`;
  const basis = settings.basis === 'phone' ? 'за телефон' : rows.some(row => row.shipping == null) ? 'по известным расходам' : 'с расходами';
  const title = `${label}\nНайдено ${rows.length} · ниже ${rub(settings.threshold)} ${basis}`;
  const parts = rows.map(row => offerText(row, settings.basis));
  return { title, html: `<b>${escape(title)}</b>\n\n${parts.join('\n\n')}` };
}

export function createTelegram(api, request = globalThis.fetch) {
  async function call(token, method, data) {
    let response;
    let payload;
    try {
      const multipart = data instanceof FormData;
      response = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: multipart ? undefined : { 'Content-Type': 'application/json' },
        body: multipart ? data : JSON.stringify(data ?? {}),
      });
      payload = await response.json();
    } catch { throw new Error('Telegram недоступен. Проверьте соединение и повторите.'); }
    if (response.ok && payload.ok === true) return payload.result;
    const code = payload.error_code ?? response.status;
    const known = {
      401: 'Telegram отклонил токен. Проверьте токен из BotFather.',
      403: 'Telegram запретил отправку. Откройте личный чат с ботом и проверьте, что он не заблокирован.',
      409: 'Этот бот уже подключён к другому сервису. Создайте отдельного бота для SalesOn.',
      429: 'Telegram ограничил частоту отправки. Повторите позже.',
    };
    throw new Error(known[code] ?? 'Telegram отклонил запрос. Проверьте подключение бота.');
  }

  async function state() {
    return (await api.storage.local.get(configKey))[configKey];
  }

  async function status() {
    const item = await state();
    return item ? { username: item.username, enabled: item.enabled } : null;
  }

  async function prepare(value) {
    const token = String(value ?? '').trim();
    if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)) throw new Error('Вставьте токен бота из BotFather.');
    if (!await api.permissions.contains({ origins: [telegramOrigin] })) throw new Error('Разрешите SalesOn доступ к Telegram.');
    const bot = await call(token, 'getMe');
    if (!bot?.is_bot || !/^[A-Za-z0-9_]{5,32}$/.test(bot.username ?? '')) throw new Error('Не удалось определить имя бота.');
    const code = crypto.randomUUID();
    await api.storage.session.set({ [setupKey]: { token, code, username: bot.username, expires: Date.now() + 15 * 60_000 } });
    return { url: `https://t.me/${bot.username}?start=${code}` };
  }

  async function connect() {
    const setup = (await api.storage.session.get(setupKey))[setupKey];
    if (!setup || setup.expires < Date.now()) throw new Error('Время подключения истекло. Получите новую ссылку.');
    const updates = await call(setup.token, 'getUpdates', { timeout: 0, allowed_updates: ['message'] });
    const start = updates.find(update => update.message?.chat?.type === 'private'
      && update.message.text === `/start ${setup.code}` && Number.isSafeInteger(update.message.chat.id));
    if (!start) throw new Error('Откройте бота по полученной ссылке, нажмите «Старт» и повторите.');
    await api.storage.local.set({ [configKey]: {
      token: setup.token, chatId: start.message.chat.id, username: setup.username, enabled: true, id: crypto.randomUUID(),
    } });
    await api.storage.session.remove(setupKey);
    return status();
  }

  async function toggle(enabled) {
    const config = await state();
    if (!config) throw new Error('Сначала подключите бота.');
    await api.storage.local.set({ [configKey]: { ...config, enabled: Boolean(enabled) } });
    return status();
  }

  async function disconnect() {
    await Promise.all([api.storage.session.remove(setupKey), api.storage.local.remove(configKey)]);
    return null;
  }

  async function test() {
    const config = await state();
    if (!config) throw new Error('Сначала подключите бота.');
    await call(config.token, 'sendMessage', { chat_id: config.chatId, text: 'SalesOn · тестовое уведомление. Telegram подключён.' });
  }

  async function send(config, settings, rows) {
    const { html, title } = telegramDigest(settings, rows);
    if (html.length <= 4096) {
      await call(config.token, 'sendMessage', { chat_id: config.chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      return;
    }
    const data = new FormData();
    data.set('chat_id', String(config.chatId));
    data.set('caption', title);
    const document = `<!doctype html><html lang="ru"><meta charset="utf-8"><title>SalesOn</title><body style="font:16px/1.5 system-ui; margin:24px; max-width:900px">${html.replaceAll('\n', '<br>')}</body></html>`;
    data.set('document', new Blob([document], { type: 'text/html;charset=UTF-8' }), 'SalesOn.html');
    await call(config.token, 'sendDocument', data);
  }

  return { status, state, prepare, connect, toggle, disconnect, test, send };
}
