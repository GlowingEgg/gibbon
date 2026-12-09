import { reconcileTabs } from './tabs.js';
import { createDispatcher, trustedSender, applyToolbar } from './dispatch.js';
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
const dispatch=createDispatcher(chrome,localCall);
function listener(external) {
  return (message,sender,respond)=>{
    if(!trustedSender(chrome,sender,external))return false;
    dispatch(message,sender,external).then(result=>respond({ok:true,result}),error=>respond({ok:false,error:{code:error.code??'HELPER_UNAVAILABLE',message:error.message}}));
    return true;
  };
}
chrome.runtime.onMessage.addListener(listener(false));
chrome.runtime.onMessageExternal.addListener(listener(true));
chrome.action.onClicked.addListener(()=>{void chrome.tabs.create({url:chrome.runtime.getURL('dashboard.html')});});
chrome.runtime.onInstalled.addListener(()=>{void applyToolbar(chrome);});
chrome.runtime.onStartup.addListener(()=>{void applyToolbar(chrome);});
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.toolbar)void applyToolbar(chrome);});
// Also restore the choice when a suspended service worker wakes.
void applyToolbar(chrome);
chrome.tabs.onRemoved.addListener(() => { void reconcileTabs(chrome); });
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.url) void reconcileTabs(chrome); });
