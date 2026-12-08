import { groupProjects, moveProject } from './model.js';
const $ = id => document.getElementById(id);
let environments = [], tabs = [], selectedId = null, renaming = null, recent = {}, loading = false;
let projectOrder = [], collapsedProjects = new Set();
const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };
async function send(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply?.ok) { const error = new Error(reply?.error?.message ?? 'Gibbon is unavailable.'); error.code = reply?.error?.code; throw error; }
  return reply.result;
}
const groups = () => groupProjects(environments, $('search').value, recent, projectOrder);
const searching = () => !!$('search').value.trim();
const isCollapsed = key => !searching() && collapsedProjects.has(key);
const visible = () => groups().filter(g=>!isCollapsed(g.key)).flatMap(g => g.environments);
function saveProjectView() {
  void chrome.storage.local.set({ projectView: { order: projectOrder, collapsed: [...collapsedProjects] } }).catch(error=>{
    $('notice').hidden=false; $('notice').textContent='Could not save project preferences. '+error.message;
  });
}
const canOpen = (e,s) => s && !e.missingWorktree && s.health !== 'stopped' && s.verification !== 'stale';
function currentService(e) { const primary = e.services.find(s => s.id === e.primaryServiceId); return canOpen(e,primary) ? primary : e.services.find(s=>canOpen(e,s)) ?? primary ?? e.services[0]; }
const icons = {
  branch: '<circle cx="6" cy="4" r="2.5"/><circle cx="6" cy="20" r="2.5"/><circle cx="18" cy="7" r="2.5"/><path d="M6 6.5v11M6 15c7 0 12-2.5 12-5.5"/>',
  arrow: '<path d="M5 19 19 5M6 5h13v13"/>',
  rename: '<path d="m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14l-1 7Z"/>',
  caret: '<path d="m9 5 7 7-7 7"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
};
function icon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  if (className) svg.setAttribute('class',className);
  svg.innerHTML = icons[name]; return svg;
}
const displayUrl = s => s?.url.replace(/^https?:\/\//,'').replace(/\/$/,'') ?? 'Waiting for a preview';
function serviceState(s) {
  return !s ? 'No server registered' : s.health === 'stopped' ? 'Stopped' : s.verification === 'stale' ? 'Outdated server' : s.health === 'unreachable' ? 'Unreachable' : s.health === 'reachable' && s.verification === 'verified' ? 'HTTP reachable' : 'Unverified';
}
function render() {
  const active=document.activeElement;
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
      const fresh=el('button','icon-button'); fresh.type='button'; fresh.title='Open '+e.effectiveName+' in a new tab'; fresh.setAttribute('aria-label',fresh.title);
      fresh.append(icon('arrow')); fresh.disabled=open.disabled; fresh.onclick=()=>openEnvironment(e,true);
      actions.append(renameButton,fresh); top.append(actions); row.append(top);
      const secondary=e.services.filter(s=>s.id!==service?.id);
      if (secondary.length) {
        const services=el('div','services');
        for (const s of secondary) {
          const link=el('button','service-link'); link.type='button'; link.setAttribute('aria-label','Open '+s.displayName+' for '+e.effectiveName);
          link.title=s.url+' · '+serviceState(s); link.disabled=!canOpen(e,s); link.onclick=event=>openEnvironment(e,event.metaKey||event.ctrlKey,s);
          link.append(el('span','service-name',s.displayName),el('span','url',displayUrl(s)),icon('arrow')); services.append(link);
        }
        row.append(services);
      }
      if (e.pendingAgentUpdates || outdated || e.aliasPinned) {
        const sync=el('div','sync-line');
        sync.append(el('span','',outdated?'Older tab preserved · opens current server':e.pendingAgentUpdates?'Agent update pending':''));
        if (e.aliasPinned) sync.append(el('span','','Name pinned')); row.append(sync);
      }
      row.onmouseenter=()=>{selectedId=e.id;markSelection();};
      list.append(row);
    }
    $('previews').append(section);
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
  if (loading || $('rename-dialog').open) return;
  loading = true;
  try {
    let offset = 0; const all = []; let state;
    do { state = await send({ type: 'snapshot', offset }); all.push(...state.environments); offset = state.nextOffset; } while (state.hasMore && all.length < 1000);
    environments = all; tabs = state.tabState; $('offline').hidden = true;
    $('connection').textContent = 'Helper connected';
    render();
  } catch (e) {
    $('connection').textContent = 'Helper unavailable';
    $('previews').replaceChildren(); $('empty').hidden = true; $('offline').hidden = false;
    $('offline-detail').textContent = e.message;
  } finally { loading = false; }
}
async function openEnvironment(e, newTab = false, service = currentService(e)) {
  if (!canOpen(e,service)) return;
  try { await send({ type: 'open', environmentId: e.id, serviceId: service.id, newTab }); window.close(); }
  catch (error) { $('notice').hidden = false; $('notice').textContent = error.message; }
}
function showRename(e) {
  renaming = e; $('rename-name').value = e.effectiveName; $('rename-error').hidden = true;
  $('rename-dialog').showModal(); $('rename-name').focus(); $('rename-name').select();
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
$('retry').onclick = load;
$('search').addEventListener('input', () => { selectedId = null; render(); });
$('search').addEventListener('keydown', e => {
  const items = visible(); const index = items.findIndex(item => item.id === selectedId);
  if (['ArrowDown', 'ArrowUp'].includes(e.key) && items.length) { e.preventDefault(); selectedId = items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].id; markSelection(true); }
  if (e.key === 'Enter' && selectedId) { e.preventDefault(); void openEnvironment(items.find(item => item.id === selectedId), e.metaKey || e.ctrlKey); }
});
document.addEventListener('keydown', e => { if (e.key === '/' && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); $('search').focus(); } });
$('shortcuts').onclick = () => send({ type: 'shortcuts' }).catch(error=>{ $('notice').hidden=false; $('notice').textContent=error.message; });
const saved=await chrome.storage.local.get(['recent','projectView']);
recent = saved.recent ?? {};
projectOrder=Array.isArray(saved.projectView?.order)?saved.projectView.order.filter(key=>typeof key==='string'):[];
collapsedProjects=new Set(Array.isArray(saved.projectView?.collapsed)?saved.projectView.collapsed.filter(key=>typeof key==='string'):[]);
await load(); $('search').focus();
setInterval(load, 5000);
