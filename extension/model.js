export function groupProjects(environments, query = '', recent = {}) {
  const search = query.trim().toLowerCase();
  const matches = environments.filter(e => [e.effectiveName,e.projectName,e.branch,e.worktreePath,...e.services.flatMap(s=>[s.displayName,s.url])].join(' ').toLowerCase().includes(search));
  const score = e => search ? e.effectiveName.toLowerCase() === search ? 2 : e.effectiveName.toLowerCase().startsWith(search) ? 1 : 0 : 0;
  matches.sort((a,b)=>score(b)-score(a)||(recent[b.id]??0)-(recent[a.id]??0)||a.effectiveName.localeCompare(b.effectiveName));
  const groups = new Map();
  for (const e of matches) {
    if (!groups.has(e.projectKey)) groups.set(e.projectKey,{key:e.projectKey,name:e.projectName,environments:[]});
    groups.get(e.projectKey).environments.push(e);
  }
  return [...groups.values()];
}
