import { openPreview, tabState, reconcileTabs } from './tabs.js';
import { NEW_TAB_ID } from './identity.js';

const pathOf = value => { try { return new URL(value).pathname; } catch { return ''; } };
export function trustedSender(api, sender, external = false) {
  const id = external ? NEW_TAB_ID : api.runtime.id;
  return sender.id === id && sender.url?.startsWith(`chrome-extension://${id}/`) &&
    (sender.frameId === undefined || sender.frameId === 0) &&
    (external ? pathOf(sender.url) === '/dashboard.html' && Number.isInteger(sender.tab?.id) :
      ['/popup.html','/dashboard.html','/settings.html'].includes(pathOf(sender.url)));
}
export async function applyToolbar(api) {
  const { toolbar } = await api.storage.local.get('toolbar');
  await api.action.setPopup({ popup: toolbar === 'page' ? '' : 'popup.html' });
}
export function createDispatcher(api, localCall) {
  return async (message, sender, external = false) => {
    if (!trustedSender(api,sender,external)) throw new Error('Untrusted Gibbon sender.');
    if (!message || typeof message.type !== 'string') throw new Error('Invalid Gibbon action.');
    const dashboard = () => api.tabs.create({ url: api.runtime.getURL('dashboard.html') });
    if (message.type === 'preferences') return api.storage.local.get(['recent','projectView']);
    if (message.type === 'saveProjectView') {
      const view=message.projectView;
      if (!view || !['order','collapsed'].every(k=>Array.isArray(view[k])&&view[k].length<=1000&&view[k].every(v=>typeof v==='string'&&v.length<=4096))) throw new Error('Invalid project preferences.');
      await api.storage.local.set({projectView:{order:view.order,collapsed:view.collapsed}});return {};
    }
    if (message.type === 'settings') { await api.runtime.openOptionsPage(); return {}; }
    if (message.type === 'dashboard') { await dashboard(); return {}; }
    // The companion can open main settings but cannot change toolbar configuration.
    if (!external) {
      if (message.type === 'settingsState') {
        let companion=false;
        try { companion=(await api.runtime.sendMessage(NEW_TAB_ID,{type:'ping'}))?.ok===true; } catch { /* Optional add-on absent/disabled. */ }
        return { toolbar:(await api.storage.local.get('toolbar')).toolbar==='page'?'page':'popup', companion };
      }
      if (message.type === 'setToolbar') {
        if (!['popup','page'].includes(message.toolbar)) throw new Error('Invalid toolbar choice.');
        await api.storage.local.set({toolbar:message.toolbar});await applyToolbar(api);return {};
      }
      if (message.type === 'manageNewTab') { await api.tabs.create({url:`chrome://extensions/?id=${NEW_TAB_ID}`});return {}; }
      if (message.type === 'shortcuts') { await api.tabs.create({ url:'chrome://extensions/shortcuts' });return {}; }
    }
    if (message.type === 'snapshot') {
      const result = await localCall('list_environments', { offset: message.offset ?? 0, limit: 50 });
      await reconcileTabs(api);
      return { ...result, tabState: await tabState(api) };
    }
    if (message.type === 'rename') return localCall('rename_environment', { environmentId: message.environmentId, name: message.name, expectedRevision: message.expectedRevision });
    if (message.type === 'start') return localCall('start_service',{serviceId:message.serviceId,generationId:message.generationId,launchId:message.launchId});
    if (message.type === 'remove') return localCall('remove_environment',{environmentId:message.environmentId,expectedRevision:message.expectedRevision,services:message.services});
    if (message.type === 'open') {
      // Fetch the canonical target. Neither page can select arbitrary URLs/tabs.
      let offset = 0, selected;
      do {
        const page = await localCall('list_environments', { offset, limit: 100 });
        selected = page.environments.find(e => e.id === message.environmentId);
        if (selected || !page.hasMore) break;
        offset = page.nextOffset;
      } while (offset < 10_000);
      const service = selected?.services.find(s => s.id === message.serviceId);
      if (!service) throw new Error('This preview is no longer registered. Refresh Gibbon.');
      if (message.generationId !== service.generationId) throw new Error('This server changed. Refresh Gibbon before opening it.');
      if (selected.removal?.status==='stopping' || service.startup?.status==='starting') throw new Error('This preview is still starting or stopping. Try again when it finishes.');
      if (service.startup?.status==='failed') throw new Error('This server did not start. Check its error or retry the saved command.');
      if (selected.missingWorktree || service.health === 'stopped' || service.verification === 'stale') throw new Error('This server is outdated. Start it using its saved command, or ask the agent to register its current preview.');
      const isDashboard=pathOf(sender.url)==='/dashboard.html';
      const source=isDashboard&&!message.focusExisting&&!message.newTab ? {tabId:sender.tab?.id,url:sender.url,newTab:external} : null;
      if (source && !Number.isInteger(source.tabId)) throw new Error('Gibbon could not identify its dashboard tab.');
      return openPreview(api, selected.id, service, !!message.newTab, source);
    }
    throw new Error('Unknown Gibbon action.');
  };
}
