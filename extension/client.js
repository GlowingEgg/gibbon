import { MAIN_ID } from './identity.js';
export const fullPage = document.body.dataset.surface === 'page';
export async function send(message) {
  let reply;
  try { reply = await chrome.runtime.sendMessage(MAIN_ID, message); }
  catch (error) { throw new Error('Gibbon is unavailable. Enable the main Gibbon extension, then try again. ' + error.message); }
  if (!reply?.ok) { const error = new Error(reply?.error?.message ?? 'Gibbon is unavailable.'); error.code = reply?.error?.code; throw error; }
  return reply.result;
}
