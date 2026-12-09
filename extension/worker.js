import { openPreview, tabState, reconcileTabs } from './tabs.js';
import { buildInfo } from './build.js';

const HOST = 'dev.gibbon.bridge';
function localCall(method, params = {}) {
  const requestId = crypto.randomUUID();
  return chrome.runtime.sendNativeMessage(HOST, { protocolVersion: 1, clientBuild: buildInfo.buildId, requestId, method, params, actor: 'browser', ...(['rename_environment','start_service','remove_environment'].includes(method) ? { idempotencyKey: requestId } : {}) }).then(reply => {
    if (reply.protocolVersion !== 1 || reply.requestId !== requestId) throw new Error('Helper version mismatch. Rebuild and reload Gibbon.');
    if (!reply.ok) { const error = new Error(reply.error.message); error.code = reply.error.code; throw error; }
    return reply.result;
  });
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  (async () => {
    if (message.type === 'snapshot') {
      const result = await localCall('list_environments', { offset: message.offset ?? 0, limit: 50 });
      await reconcileTabs(chrome);
      return { ...result, tabState: await tabState(chrome) };
    }
    if (message.type === 'rename') return localCall('rename_environment', { environmentId: message.environmentId, name: message.name, expectedRevision: message.expectedRevision });
    if (message.type==='start') return localCall('start_service',{serviceId:message.serviceId,generationId:message.generationId,launchId:message.launchId});
    if (message.type==='remove') return localCall('remove_environment',{environmentId:message.environmentId,expectedRevision:message.expectedRevision,services:message.services});
    if (message.type === 'open') {
      // Fetch the registered destination; popup messages cannot supply an arbitrary URL.
      let offset = 0, selected;
      do {
        const page = await localCall('list_environments', { offset, limit: 100 });
        selected = page.environments.find(e => e.id === message.environmentId);
        if (selected || !page.hasMore) break;
        offset = page.nextOffset;
      } while (offset < 10_000);
      const service = selected?.services.find(s => s.id === message.serviceId);
      if (!service) throw new Error('This preview is no longer registered. Refresh Gibbon.');
      if (selected.removal?.status==='stopping' || service.startup?.status==='starting') throw new Error('This preview is still starting or stopping. Try again when it finishes.');
      if (service.startup?.status==='failed') throw new Error('This server did not start. Check its error or retry the saved command.');
      if (selected.missingWorktree || service.health === 'stopped' || service.verification === 'stale') throw new Error('This server is outdated. Start it using its saved command, or ask the agent to register its current preview.');
      return openPreview(chrome, selected.id, service, !!message.newTab);
    }
    if (message.type === 'shortcuts') { await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); return {}; }
    throw new Error('Unknown Gibbon action.');
  })().then(result => respond({ ok: true, result }), error => respond({ ok: false, error: { code: error.code ?? 'HELPER_UNAVAILABLE', message: error.message } }));
  return true;
});
chrome.tabs.onRemoved.addListener(() => { void reconcileTabs(chrome); });
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.url) void reconcileTabs(chrome); });
