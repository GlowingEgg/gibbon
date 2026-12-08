import test from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects, moveProject } from '../extension/model.js';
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
test('saved project order survives recency changes and filtering, with new projects appended',()=>{
  const items=[env(1,'clone-a','Alpha'),env(2,'clone-b','Beta'),env(3,'new-project','Gamma')];
  assert.deepEqual(groupProjects(items,'',{1:100},['clone-b','clone-a']).map(g=>g.key),['clone-b','clone-a','new-project']);
  assert.deepEqual(groupProjects(items,'API',{1:100},['clone-b','clone-a']).map(g=>g.key),['clone-b','clone-a','new-project']);
  assert.deepEqual(groupProjects(items,'4001',{},['clone-b','clone-a']).map(g=>g.key),['clone-a']);
});
test('moving projects swaps adjacent canonical keys without mutating order or crossing boundaries',()=>{
  const original=['clone-a','clone-b','clone-c'];
  assert.deepEqual(moveProject(original,'clone-b',-1),['clone-b','clone-a','clone-c']);
  assert.deepEqual(moveProject(original,'clone-b',1),['clone-a','clone-c','clone-b']);
  assert.deepEqual(moveProject(original,'clone-a',-1),original);
  assert.deepEqual(moveProject(original,'clone-c',1),original);
  assert.deepEqual(original,['clone-a','clone-b','clone-c']);
});
