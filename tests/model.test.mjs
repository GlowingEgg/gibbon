import test from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects } from '../extension/model.js';
const env=(id,projectKey,name,projectName='App')=>({id,projectKey,effectiveName:name,projectName,branch:'main',worktreePath:`/work/${id}`,services:[{displayName:'API',url:`http://localhost:${4000+id}`} ]});
test('grouping uses canonical project keys and flattening follows displayed group order',()=>{
  const items=[env(1,'clone-a','Alpha'),env(2,'clone-b','Beta'),env(3,'clone-a','Gamma')];
  const groups=groupProjects(items,'',{3:30,2:20,1:10});
  assert.deepEqual(groups.map(g=>g.key),['clone-a','clone-b']);
  assert.deepEqual(groups.flatMap(g=>g.environments.map(e=>e.id)),[3,1,2]);
  assert.equal(items[0].id,1);
});
test('search includes server labels and URLs and prioritizes exact/prefix task matches',()=>{
  const items=[env(1,'a','API'),env(2,'b','API work'),env(3,'a','Zebra')];
  assert.deepEqual(groupProjects(items,'api').flatMap(g=>g.environments.map(e=>e.id)),[1,3,2]);
  assert.deepEqual(groupProjects(items,'4002').flatMap(g=>g.environments.map(e=>e.id)),[2]);
  assert.equal(groupProjects(items,'missing').length,0);
});
