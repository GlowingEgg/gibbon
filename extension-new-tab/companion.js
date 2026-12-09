import { MAIN_ID } from './identity.js';
// Presence only. All registry, tab, preference and native work stays in main.
chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (sender.id !== MAIN_ID || message?.type !== 'ping') return false;
  respond({ ok: true });
});
