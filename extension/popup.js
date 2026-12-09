import { groupProjects, moveProject } from './model.js';
import { fullPage, send } from './client.js';
const $ = id => document.getElementById(id);
let environments = [], tabs = [], selectedId = null, renaming = null, removing = null, recent = {}, loading = false, lastLoaded = 0;
let projectOrder = [], collapsedProjects = new Set();
const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };
const groups = () => groupProjects(environments, $('search').value, recent, projectOrder);
const searching = () => !!$('search').value.trim();
const isCollapsed = key => !searching() && collapsedProjects.has(key);
const visible = () => groups().filter(g=>!isCollapsed(g.key)).flatMap(g => g.environments);
function saveProjectView() {
  void send({ type: 'saveProjectView', projectView: { order: projectOrder, collapsed: [...collapsedProjects] } }).catch(error=>{
    $('notice').hidden=false; $('notice').textContent='Could not save project preferences. '+error.message;
  });
}
const canOpen = (e,s) => s && !e.missingWorktree && e.removal?.status!=='stopping' && !s.startup && s.health !== 'stopped' && s.verification !== 'stale';
function currentService(e) { const primary = e.services.find(s => s.id === e.primaryServiceId); return canOpen(e,primary) ? primary : e.services.find(s=>canOpen(e,s)) ?? primary ?? e.services[0]; }
const icons = {
  tabs: '<rect x="8" y="3" width="13" height="14" rx="2"/><path d="M16 17v4H3V8h5"/>',
  branch: '<circle cx="6" cy="4" r="2.5"/><circle cx="6" cy="20" r="2.5"/><circle cx="18" cy="7" r="2.5"/><path d="M6 6.5v11M6 15c7 0 12-2.5 12-5.5"/>',
  arrow: '<path d="M5 19 19 5M6 5h13v13"/>',
  rename: '<path d="m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14l-1 7Z"/>',
  caret: '<path d="m9 5 7 7-7 7"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
  start: '<path d="m8 5 11 7-11 7Z"/>',
  trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
};
function icon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  if (className) svg.setAttribute('class',className);
  svg.innerHTML = icons[name]; return svg;
}
function jumpControl(e,s) {
  const button=el('button','icon-button jump-button');button.type='button';
  button.title='Jump to the tracked '+s.displayName+' tab for '+e.effectiveName;button.setAttribute('aria-label',button.title);
  button.append(icon('tabs'));button.hidden=!tabs.some(t=>t.environmentId===e.id&&t.serviceId===s.id&&t.generationId===s.generationId);
  button.disabled=!canOpen(e,s);button.onclick=()=>openEnvironment(e,false,s,true);return button;
}
const displayUrl = s => s?.url.replace(/^https?:\/\//,'').replace(/\/$/,'') ?? 'Waiting for a preview';
function serviceState(s) {
  return !s ? 'No server registered' : s.startup?.status==='starting'?'Starting':s.startup?.status==='failed'?'Start failed':s.health === 'stopped' ? 'Stopped' : s.verification === 'stale' ? 'Outdated server' : s.health === 'unreachable' ? 'Unreachable' : s.health === 'reachable' && s.verification === 'verified' ? 'HTTP reachable' : 'Unverified';
}
function startControl(e,s) {
  const button=el('button','icon-button start-button');button.type='button';
  const starting=s.startup?.status==='starting';
  button.setAttribute('aria-label',(starting?'Starting ':'Start ')+s.displayName+' for '+e.effectiveName);
  button.title=starting?'Starting the saved command':s.launch?'Start '+s.displayName+'\n'+[s.launch.executable,...s.launch.args.map(a=>JSON.stringify(a))].join(' ')+'\n'+s.launch.cwd:'No saved start command. Ask your agent to register one.';
  button.disabled=starting || !s.launch || !s.launchId || e.removal?.status==='stopping';
  button.hidden=!starting && s.health==='reachable' && s.verification==='verified';
  if(starting)button.classList.add('starting');button.append(icon('start'));
  button.onclick=()=>{button.disabled=true;void startPreview(e,s);};return button;
}
async function startPreview(e,s) {
  try {
    const result=await send({type:'start',serviceId:s.id,generationId:s.generationId,launchId:s.launchId});
    environments=environments.map(item=>item.id===e.id?result.environment:item);render();lastLoaded=0;void load();
  }catch(error){$('notice').hidden=false;$('notice').textContent=error.message;void load();}
}
function render() {
  const active=document.activeElement;
  const focusedRow=active?.closest('.preview')?.dataset.id;
  const focusedLabel=active?.getAttribute('aria-label');
  const focusedProject=active?.closest('.project-group')?.dataset.projectKey;
  const focusedAction=active?.dataset.action;
  const projects = groups(), items = projects.filter(g=>!isCollapsed(g.key)).flatMap(g=>g.environments);
  const allProjects=groupProjects(environments,'',recent,projectOrder);
  if (!items.some(e=>e.id===selectedId)) selectedId=items[0]?.id??null;
  $('previews').replaceChildren();
  $('empty').hidden=projects.length>0;
  $('empty').querySelector('h2').textContent=$('search').value?'No matching previews':'No previews yet';
  $('empty').querySelector('p').textContent=$('search').value?'Try a name, branch, project, server, or worktree path.':'Start a dev server in a Git worktree. It will appear here automatically.';
  $('empty').querySelector('code').hidden=!!$('search').value;
  for (const project of projects) {
    const collapsed=isCollapsed(project.key);
    const section=el('section','project-group'+(collapsed?' collapsed':'')); section.dataset.projectKey=project.key;
    const heading=el('div','section-label'); heading.title=project.key;
    const title=el('h2','project-heading'), toggle=el('button','project-toggle'); toggle.type='button'; toggle.dataset.action='toggle';
    toggle.setAttribute('aria-label',(collapsed?'Expand ':'Collapse ')+project.name); toggle.setAttribute('aria-expanded',String(!collapsed));
    toggle.setAttribute('aria-controls','project-worktrees-'+projects.indexOf(project));
    toggle.title=searching()?'Matching worktrees are shown during search':(collapsed?'Expand ':'Collapse ')+project.name;
    toggle.disabled=searching(); toggle.append(icon('caret','collapse-caret'),el('span','',project.name)); title.append(toggle);
    toggle.onclick=()=>{
      if (collapsedProjects.has(project.key)) collapsedProjects.delete(project.key); else collapsedProjects.add(project.key);
      saveProjectView(); render();
    };
    heading.append(title,el('span','project-count',project.environments.length+' '+(project.environments.length===1?'worktree':'worktrees')));
    const ordering=el('div','project-order');
    const projectIndex=allProjects.findIndex(g=>g.key===project.key);
    for (const [direction,label,iconName] of [[-1,'up','up'],[1,'down','down']]) {
      const button=el('button','project-move'); button.type='button'; button.dataset.action=label;
      button.title=searching()?'Clear search to reorder projects':'Move '+project.name+' '+label;
      button.setAttribute('aria-label','Move '+project.name+' '+label);
      button.disabled=searching() || projectIndex+direction<0 || projectIndex+direction>=allProjects.length;
      button.append(icon(iconName)); button.onclick=()=>{
        projectOrder=moveProject(allProjects.map(g=>g.key),project.key,direction);
        saveProjectView(); render();
      };
      ordering.append(button);
    }
    heading.append(el('span','project-rule'),ordering);
    section.append(heading);
    if (projects.some(g=>g.key!==project.key && g.name===project.name)) section.append(el('div','project-path',project.key.replace(/\/\.git$/,'')));
    const list=el('ul'); list.id=toggle.getAttribute('aria-controls'); list.setAttribute('aria-label',project.name+' worktrees'); list.hidden=collapsed; section.append(list);
    if (collapsed) { $('previews').append(section); continue; }
    for (const e of project.environments) {
      const service=currentService(e), state=serviceState(service);
      const outdated=e.services.some(s=>tabs.some(t=>t.environmentId===e.id && t.serviceId===s.id && t.generationId!==s.generationId));
      const row=el('li','preview'+(e.id===selectedId?' selected':'')); row.dataset.id=e.id;
      const top=el('div','preview-top'), open=el('button','open-preview'); open.type='button';
      open.setAttribute('aria-label','Open '+(service?.displayName??'preview')+' for '+e.effectiveName);
      open.title=e.worktreePath+'\n'+(e.branch??'detached HEAD')+' · '+state+(service?'\n'+service.url:'');
      open.disabled=!canOpen(e,service);
      open.onclick=event=>openEnvironment(e,event.metaKey||event.ctrlKey);
      const dot=el('span','status-dot'+(state==='HTTP reachable'?' live':['Outdated server','Unreachable','Stopped'].includes(state)?' warn':''));
      dot.title=state;
      const copy=el('div','preview-copy'); copy.append(el('h3','',e.effectiveName),el('span','url',displayUrl(service)));
      open.append(dot,icon('branch','branch-icon'),copy); top.append(open);
      const actions=el('div','row-actions'), renameButton=el('button','icon-button rename-button');
      renameButton.type='button'; renameButton.title='Rename '+e.effectiveName; renameButton.setAttribute('aria-label',renameButton.title);
      renameButton.append(icon('rename')); renameButton.onclick=()=>showRename(e);
      renameButton.disabled=e.removal?.status==='stopping';
      const removeButton=el('button','icon-button remove-button');removeButton.type='button';removeButton.setAttribute('aria-label','Remove '+e.effectiveName+' from Gibbon');
      removeButton.title='Stop servers and remove '+e.effectiveName+' from Gibbon';removeButton.append(icon('trash'));
      removeButton.disabled=e.removal?.status==='stopping' || e.services.some(s=>s.startup?.status==='starting');removeButton.onclick=()=>showRemove(e);
      const fresh=el('button','icon-button'); fresh.type='button'; fresh.title='Open '+e.effectiveName+' in a new tab'; fresh.setAttribute('aria-label',fresh.title);
      fresh.append(icon('arrow')); fresh.disabled=open.disabled; fresh.onclick=()=>openEnvironment(e,true);
      if(service)actions.append(startControl(e,service));actions.append(renameButton,removeButton,fresh);
      if (fullPage && service) actions.append(jumpControl(e,service)); top.append(actions); row.append(top);
      const secondary=e.services.filter(s=>s.id!==service?.id);
      if (secondary.length) {
        const services=el('div','services');
        for (const s of secondary) {
          const link=el('button','service-link'); link.type='button'; link.setAttribute('aria-label','Open '+s.displayName+' for '+e.effectiveName);
          link.title=s.url+' · '+serviceState(s); link.disabled=!canOpen(e,s); link.onclick=event=>openEnvironment(e,event.metaKey||event.ctrlKey,s);
          link.append(el('span','service-name',s.displayName),el('span','url',displayUrl(s)),icon('arrow'));
          const serviceRow=el('div','service-row');serviceRow.append(link,startControl(e,s));if(fullPage)serviceRow.append(jumpControl(e,s));services.append(serviceRow);
        }
        row.append(services);
      }
      if (e.pendingAgentUpdates || outdated || e.aliasPinned) {
        const sync=el('div','sync-line');
        sync.append(el('span','',outdated?'Older tab preserved · opens current server':e.pendingAgentUpdates?'Agent update pending':''));
        if (e.aliasPinned) sync.append(el('span','','Name pinned')); row.append(sync);
      }
      if(e.removal)row.append(el('div','lifecycle-message',e.removal.status==='stopping'?'Stopping servers…':e.removal.error??'Could not remove this entry.'));
      for(const s of e.services) if(s.startup) {
        const message=el('div','lifecycle-message',s.startup.status==='starting'?'Starting '+s.displayName+'…':s.displayName+': '+s.startup.error);
        if(s.startup.logPath)message.title='Log: '+s.startup.logPath;row.append(message);
      }
      row.onmouseenter=()=>{selectedId=e.id;markSelection();};
      list.append(row);
    }
    $('previews').append(section);
  }
  if (focusedRow && focusedLabel) {
    const row=[...$('previews').querySelectorAll('.preview')].find(e=>e.dataset.id===focusedRow);
    [...(row?.querySelectorAll('button')??[])].find(b=>b.getAttribute('aria-label')===focusedLabel)?.focus({preventScroll:true});
  }
  if (focusedProject && focusedAction) {
    const section=[...$('previews').children].find(e=>e.dataset.projectKey===focusedProject);
    const control=section?.querySelector('[data-action="'+focusedAction+'"]');
    (control && !control.disabled ? control : section?.querySelector('.project-toggle'))?.focus({preventScroll:true});
  }
}
function markSelection(scroll = false) {
  for (const row of $('previews').querySelectorAll('.preview')) { row.classList.toggle('selected', row.dataset.id === selectedId); if (scroll && row.dataset.id === selectedId) row.scrollIntoView({ block: 'nearest' }); }
}
async function load() {
  if (document.hidden || loading || $('rename-dialog').open || $('remove-dialog').open) return;
  loading = true;
  try {
    let offset = 0; const all = []; let state;
    do { state = await send({ type: 'snapshot', offset }); all.push(...state.environments); offset = state.nextOffset; } while (state.hasMore && all.length < 1000);
    environments = all; tabs = state.tabState; $('offline').hidden = true;
    $('connection').textContent = 'Helper connected';
    lastLoaded=Date.now();
    render();
  } catch (e) {
    lastLoaded=Date.now();
    $('connection').textContent = 'Helper unavailable';
    $('previews').replaceChildren(); $('empty').hidden = true; $('offline').hidden = false;
    $('offline-detail').textContent = e.message;
  } finally { loading = false; }
}
async function openEnvironment(e, newTab = false, service = currentService(e), focusExisting = false) {
  if (!canOpen(e,service)) return;
  try { await send({ type: 'open', environmentId: e.id, serviceId: service.id, generationId: service.generationId, newTab, focusExisting }); if (!fullPage) window.close(); }
  catch (error) { $('notice').hidden = false; $('notice').textContent = error.message; }
}
function showRename(e) {
  renaming = e; $('rename-name').value = e.effectiveName; $('rename-error').hidden = true;
  $('rename-dialog').showModal(); $('rename-name').focus(); $('rename-name').select();
}
function showRemove(e) {
  removing=e;$('remove-error').hidden=true;$('remove-detail').textContent='Stop the registered servers for “'+e.effectiveName+'” and remove its Gibbon entry?';
  $('remove-services').replaceChildren(...e.services.map(s=>el('li','',s.displayName+' · '+s.url)));
  $('remove-dialog').showModal();$('remove-cancel').focus();
}
async function removeEntry() {
  $('remove-confirm').disabled=true;
  try {
    const result=await send({type:'remove',environmentId:removing.id,expectedRevision:removing.revision,services:removing.services.map(s=>({id:s.id,generationId:s.generationId}))});
    environments=result.removed?environments.filter(e=>e.id!==removing.id):environments.map(e=>e.id===removing.id?result.environment:e);
    $('remove-dialog').close();render();$('search').focus();lastLoaded=0;void load();
  }catch(error){
    if(error.code==='CONFLICT'){$('remove-dialog').close();$('notice').hidden=false;$('notice').textContent=error.message;lastLoaded=0;await load();}
    else{$('remove-error').hidden=false;$('remove-error').textContent=error.message;}
  }
  finally{$('remove-confirm').disabled=false;}
}
async function rename(name) {
  $('save').disabled = true; $('follow').disabled = true;
  try {
    const result = await send({ type: 'rename', environmentId: renaming.id, name, expectedRevision: renaming.revision });
    environments = environments.map(e => e.id === renaming.id ? result.environment : e);
    $('rename-dialog').close(); render(); $('search').focus();
  } catch (e) {
    $('rename-error').hidden = false; $('rename-error').textContent = e.message;
    if (e.code === 'CONFLICT') { $('rename-dialog').close(); $('notice').hidden = false; $('notice').textContent = e.message; await load(); }
  } finally { $('save').disabled = false; $('follow').disabled = false; }
}
$('rename-form').addEventListener('submit', e => { e.preventDefault(); const value = $('rename-name').value.trim(); if (value) void rename(value); });
$('follow').onclick = () => rename(null);
$('cancel').onclick = () => $('rename-dialog').close();
$('remove-form').addEventListener('submit',event=>{event.preventDefault();void removeEntry();});
$('remove-cancel').onclick=()=>$('remove-dialog').close();
$('retry').onclick = load;
$('search').addEventListener('input', () => { selectedId = null; render(); });
$('search').addEventListener('keydown', e => {
  const items = visible(); const index = items.findIndex(item => item.id === selectedId);
  if (['ArrowDown', 'ArrowUp'].includes(e.key) && items.length) { e.preventDefault(); selectedId = items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].id; markSelection(true); }
  if (e.key === 'Enter' && selectedId) { e.preventDefault(); void openEnvironment(items.find(item => item.id === selectedId), e.metaKey || e.ctrlKey, undefined, e.altKey); }
});
document.addEventListener('keydown', e => { if (e.key === '/' && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); $('search').focus(); } });
$('shortcuts').onclick = () => send({ type: 'settings' }).catch(error=>{ $('notice').hidden=false; $('notice').textContent=error.message; });
// Paint the shell immediately; preferences and helper snapshots arrive asynchronously.
async function initialize() {
  try {
    const saved=await send({type:'preferences'});
    recent=saved.recent??{};
    projectOrder=Array.isArray(saved.projectView?.order)?saved.projectView.order.filter(key=>typeof key==='string'):[];
    collapsedProjects=new Set(Array.isArray(saved.projectView?.collapsed)?saved.projectView.collapsed.filter(key=>typeof key==='string'):[]);
  } catch (error) { $('notice').hidden=false; $('notice').textContent=error.message; }
  await load();
  if (!fullPage) $('search').focus();
}
$('full-page')?.addEventListener('click',()=>send({type:'dashboard'}).then(()=>window.close()).catch(error=>{
  $('notice').hidden=false;$('notice').textContent=error.message;
}));
void initialize();
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void load();});
window.addEventListener('focus',()=>{if(Date.now()-lastLoaded>1000)void load();});
setInterval(()=>{
  const pending=environments.some(e=>e.removal?.status==='stopping'||e.services.some(s=>s.startup?.status==='starting'));
  if(!document.hidden&&Date.now()-lastLoaded>=(pending?1000:15000))void load();
},1000);
