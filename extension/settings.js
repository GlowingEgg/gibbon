import { send } from './client.js';
const error = e => { document.getElementById('error').hidden=false; document.getElementById('error').textContent=e.message; };
async function load() {
  const settings=await send({type:'settingsState'});
  document.querySelector(`input[value="${settings.toolbar === 'page' ? 'page' : 'popup'}"]`).checked=true;
  document.getElementById('companion-status').textContent=settings.companion ? 'New Tab add-on is enabled. Chrome chooses the active New Tab provider.' : 'New Tab add-on is not connected. Your existing New Tab provider is preserved by Gibbon.';
}
for (const radio of document.querySelectorAll('input[name="toolbar"]')) radio.onchange=async()=>{
  try { await send({type:'setToolbar',toolbar:radio.value}); document.getElementById('saved').textContent='Saved. Toolbar and shortcut open the '+(radio.value==='page'?'full page.':'compact popup.'); }
  catch(e){error(e);await load().catch(error);}
};
document.getElementById('shortcuts').onclick=()=>send({type:'shortcuts'}).catch(error);
document.getElementById('manage').onclick=()=>send({type:'manageNewTab'}).catch(error);
window.addEventListener('focus',()=>load().catch(error));
void load().catch(error);
