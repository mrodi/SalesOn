import { alarmPrefix, alertPrefix, createMonitor } from './monitor.mjs';
import { marketplaces } from './market.mjs';
import { disabledShops, disabledShopsKey, savedShops, shopPermission, shopsKey, shopSettings } from './shops.mjs';
import { createTelegram } from './telegram.mjs';

const telegram = createTelegram(chrome);
const trustedStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
trustedStorage.catch(error => console.error(error.message));
const monitor = createMonitor(chrome, undefined, telegram);
let telegramUpdates = Promise.resolve();
function updateTelegram(callback) {
  const result = telegramUpdates.then(() => trustedStorage).then(callback);
  telegramUpdates = result.catch(() => {});
  return result;
}
let shopUpdates = Promise.resolve();
function updateShops(callback) {
  const result = shopUpdates.then(callback);
  shopUpdates = result.catch(() => {});
  return result;
}
function fromDashboard(sender) {
  return sender?.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL('index.html');
}
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('index.html') }));
chrome.runtime.onStartup.addListener(() => monitor.restore().catch(console.error));
chrome.runtime.onInstalled.addListener(() => monitor.restore().catch(console.error));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name.startsWith(alarmPrefix)) monitor.runWatch(name.slice(alarmPrefix.length)).catch(console.error);
});
chrome.notifications.onClicked.addListener(id => {
  if (id.startsWith(alertPrefix)) monitor.openOffer(id).catch(console.error);
});

chrome.runtime.onConnect.addListener(port => {
  if (!['manual-scan', 'goods-scan'].includes(port.name) || !fromDashboard(port.sender)) return;
  const scan = port.name === 'goods-scan' ? monitor.manualGoods : monitor.manual;
  const controller = new AbortController();
  const { signal } = controller;
  const send = message => {
    if (signal.aborted) return;
    try { port.postMessage(message); } catch { controller.abort(); }
  };
  port.onDisconnect.addListener(() => controller.abort());
  const start = ({ settings }) => {
    port.onMessage.removeListener(start);
    const progress = (source, detail) => send({ type: 'progress', source, detail });
    const partial = value => send({ type: 'partial', value });
    scan(settings, { signal, progress, partial }).then(
      value => send({ type: 'result', value }), error => send({ type: 'error', message: error.message }),
    );
  };
  port.onMessage.addListener(start);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!fromDashboard(sender)) return false;
  const actions = {
    save: () => monitor.save(message.settings, message.id),
    toggle: () => monitor.change(message.id, 'toggle'),
    delete: () => monitor.change(message.id, 'delete'),
    'telegram-status': () => updateTelegram(telegram.status),
    'telegram-prepare': () => updateTelegram(() => telegram.prepare(message.token)),
    'telegram-connect': () => updateTelegram(telegram.connect),
    'telegram-toggle': () => updateTelegram(() => telegram.toggle(message.enabled)),
    'telegram-test': () => updateTelegram(telegram.test),
    'telegram-disconnect': () => updateTelegram(telegram.disconnect),
    'shop-save': () => updateShops(async () => {
      const shops = await savedShops();
      const shop = shopSettings(message.shop);
      if (marketplaces.some(source => source.host.replace(/^www\./, '') === shop.id.replace(/^www\./, ''))) throw new Error('Этот магазин уже есть в списке.');
      if (!await chrome.permissions.contains({ origins: [shopPermission(shop)] })) throw new Error('Разрешение для магазина не выдано.');
      await chrome.storage.local.set({ [shopsKey]: [...shops.filter(item => item.id !== shop.id), shop] });
    }),
    'shop-toggle': () => updateShops(async () => {
      const shops = await savedShops();
      if (![...marketplaces, ...shops].some(shop => shop.id === message.id)) throw new Error('Магазин уже удалён.');
      const disabled = await disabledShops();
      if (message.enabled) disabled.delete(message.id);
      else disabled.add(message.id);
      await chrome.storage.local.set({ [disabledShopsKey]: [...disabled] });
    }),
    'shop-delete': () => updateShops(async () => {
      const shops = await savedShops();
      const shop = shops.find(item => item.id === message.id);
      if (shop) await chrome.permissions.remove({ origins: [shopPermission(shop)] });
      const disabled = await disabledShops();
      disabled.delete(message.id);
      await chrome.storage.local.set({ [shopsKey]: shops.filter(item => item.id !== message.id), [disabledShopsKey]: [...disabled] });
    }),
  };
  if (!Object.hasOwn(actions, message.type)) return false;
  Promise.resolve().then(actions[message.type]).then(value => respond({ value }), error => respond({ error: error.message }));
  return true;
});
