// Persist tab mappings only for this browser session. Reusing a port never adopts a tab.
const KEY = 'previewTabs';
const validTarget = value => {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password) throw new Error('Invalid registered preview URL.');
  return u;
};
export async function tabState(api) { return (await api.storage.session.get(KEY))[KEY] ?? []; }
async function reconcile(api) {
  const mapped = await tabState(api);
  const kept = [];
  for (const entry of mapped) {
    try {
      const tab = await api.tabs.get(entry.tabId);
      const url = tab.url || tab.pendingUrl;
      if (url && new URL(url).origin === new URL(entry.url).origin) kept.push(entry);
    } catch { /* Closed tabs and navigations away lose their association. */ }
  }
  await api.storage.session.set({ [KEY]: kept });
  return kept;
}
// Serialize read/modify/write of tab mappings and simultaneous open clicks.
let queue = Promise.resolve();
export function reconcileTabs(api) {
  const work = queue.then(() => reconcile(api));
  queue = work.catch(() => {});
  return work;
}
export function openPreview(api, environmentId, service, newTab = false, source = null) {
  const work = queue.then(async () => {
    validTarget(service.url);
    let entries = await reconcile(api);
    if (!newTab && !source) {
      const candidates = entries.filter(t => t.environmentId === environmentId && t.serviceId === service.id && t.generationId === service.generationId).sort((a,b) => b.lastUsed - a.lastUsed);
      for (const entry of candidates) {
        try {
          const tab = await api.tabs.get(entry.tabId);
          await api.windows.update(tab.windowId, { focused: true });
          await api.tabs.update(tab.id, { active: true });
          entry.lastUsed = Date.now(); await api.storage.session.set({ [KEY]: entries });
          await recent(api, environmentId);
          return { outcome: 'focused', tabId: tab.id };
        } catch { /* A concurrently closed tab is replaced below. */ }
      }
    }
    let tab;
    if (source && !newTab) {
      // Recheck at the last moment. Never replace an app tab or an address-bar
      // navigation that won the race while the helper snapshot was loading.
      const current = await api.tabs.get(source.tabId);
      const allowed = url => url === source.url || (source.newTab && url === 'chrome://newtab/');
      if (!allowed(current.url) || (current.pendingUrl && !allowed(current.pendingUrl))) throw new Error('This tab has navigated away from Gibbon. Open the preview again from Gibbon.');
      tab = await api.tabs.update(current.id, { url: service.url, active: true });
    } else tab = await api.tabs.create({ url: service.url, active: true });
    // Re-read after creation because onUpdated may have reconciled in the meantime.
    entries = await tabState(api);
    entries.push({ environmentId, serviceId: service.id, generationId: service.generationId, tabId: tab.id, url: service.url, lastUsed: Date.now() });
    await api.storage.session.set({ [KEY]: entries });
    await recent(api, environmentId);
    return { outcome: source && !newTab ? 'navigated' : 'opened', tabId: tab.id };
  });
  queue = work.catch(() => {});
  return work;
}
async function recent(api, environmentId) {
  const recent = (await api.storage.local.get('recent')).recent ?? {};
  recent[environmentId] = Date.now();
  await api.storage.local.set({ recent });
}
