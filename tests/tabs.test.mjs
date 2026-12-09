import test from 'node:test';
import assert from 'node:assert/strict';
import { openPreview, reconcileTabs, tabState } from '../extension/tabs.js';

function browser() {
  const session = {}, local = {}, tabs = new Map(), updates = [], windows = [];
  let next = 1;
  const storage = data => ({ async get(key) { return { [key]: structuredClone(data[key]) }; }, async set(value) { Object.assign(data, structuredClone(value)); } });
  const api = { storage: { session: storage(session), local: storage(local) }, tabs: {
    async create({ url }) { const tab = { id: next++, windowId: 1, url }; tabs.set(tab.id, tab); return tab; },
    async get(id) { const tab = tabs.get(id); if (!tab) throw Error('Tab closed'); return tab; },
    async update(id, options) { updates.push({ id, options }); const tab=await this.get(id); Object.assign(tab,options); return tab; },
  }, windows: { async update(id, options) { windows.push({ id, options }); } } };
  return { api, tabs, updates, windows };
}
const service = { id: 'web', generationId: 'g1', url: 'http://localhost:4317/' };

test('opening focuses its tracked tab and owning window, preserving deep navigation', async () => {
  const b = browser();
  const opened = await openPreview(b.api, 'env-a', service);
  b.tabs.get(opened.tabId).windowId = 8;
  b.tabs.get(opened.tabId).url = 'http://localhost:4317/settings?draft=1';
  const focused = await openPreview(b.api, 'env-a', service);
  assert.equal(focused.outcome, 'focused'); assert.equal(focused.tabId, opened.tabId);
  assert.deepEqual(b.windows.at(-1), { id: 8, options: { focused: true } });
  assert.deepEqual(b.updates.at(-1).options, { active: true });
  assert.equal(b.tabs.size, 1);
});
test('a new generation preserves old tabs; reusing another environment’s port never adopts them', async () => {
  const b = browser();
  const old = await openPreview(b.api, 'env-a', service);
  const next = await openPreview(b.api, 'env-a', { ...service, generationId: 'g2', url: 'http://localhost:4318/' });
  const other = await openPreview(b.api, 'env-b', { ...service, id: 'web-b' });
  assert.notEqual(next.tabId, old.tabId); assert.notEqual(other.tabId, old.tabId);
  assert.equal(b.tabs.get(old.tabId).url, service.url);
  assert.equal((await tabState(b.api)).length, 3);
});
test('closed and unrelated tabs are reconciled; open-new and concurrent opens behave explicitly', async () => {
  const b = browser();
  const [a, same] = await Promise.all([openPreview(b.api, 'env-a', service), openPreview(b.api, 'env-a', service)]);
  assert.equal(a.tabId, same.tabId);
  const fresh = await openPreview(b.api, 'env-a', service, true);
  assert.notEqual(a.tabId, fresh.tabId);
  b.tabs.delete(a.tabId); b.tabs.get(fresh.tabId).url = 'https://example.com';
  assert.equal((await reconcileTabs(b.api)).length, 0);
  const unknown = await b.api.tabs.create({ url: service.url });
  const opened = await openPreview(b.api, 'env-a', service);
  assert.notEqual(opened.tabId, unknown.id);
  await assert.rejects(() => openPreview(b.api, 'env-x', { ...service, url: 'javascript:alert(1)' }));
});

test('dashboard navigation tracks its current tab while explicit focus preserves an existing draft', async () => {
  const b=browser();
  const draft=await openPreview(b.api,'env-a',service);
  b.tabs.get(draft.tabId).url=service.url+'draft/unsaved';
  const source=await b.api.tabs.create({url:'chrome-extension://main/dashboard.html'});
  const navigated=await openPreview(b.api,'env-a',service,false,{tabId:source.id,url:source.url});
  assert.equal(navigated.outcome,'navigated');assert.equal(navigated.tabId,source.id);
  assert.equal(b.tabs.size,2);assert.equal(b.tabs.get(draft.tabId).url,service.url+'draft/unsaved');
  const focused=await openPreview(b.api,'env-a',service);
  assert.equal(focused.outcome,'focused');assert.ok([source.id,draft.tabId].includes(focused.tabId));
  assert.equal((await tabState(b.api)).length,2);
});
test('dashboard source cannot overwrite an app or a pending address-bar navigation', async () => {
  const b=browser();const url='chrome-extension://main/dashboard.html';
  const source=await b.api.tabs.create({url});
  b.tabs.get(source.id).pendingUrl='https://example.com/';
  await assert.rejects(openPreview(b.api,'env-a',service,false,{tabId:source.id,url}),/navigated away/);
  delete b.tabs.get(source.id).pendingUrl;b.tabs.get(source.id).url='https://example.com/';
  await assert.rejects(openPreview(b.api,'env-a',service,false,{tabId:source.id,url}),/navigated away/);
  assert.equal(b.tabs.get(source.id).url,'https://example.com/');
  assert.equal((await tabState(b.api)).length,0);
});
test('Chrome New Tab URL is accepted only for a verified companion source; new-tab modifier leaves it intact', async () => {
  const b=browser();const source=await b.api.tabs.create({url:'chrome://newtab/'});
  const options={tabId:source.id,url:'chrome-extension://companion/dashboard.html',newTab:true};
  const fresh=await openPreview(b.api,'env-a',service,true,options);
  assert.notEqual(fresh.tabId,source.id);assert.equal(source.url,'chrome://newtab/');
  const used=await openPreview(b.api,'env-a',service,false,options);
  assert.equal(used.tabId,source.id);assert.equal(source.url,service.url);
});
