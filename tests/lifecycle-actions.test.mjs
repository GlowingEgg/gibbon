import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { access,writeFile } from 'node:fs/promises';
import { Registry } from '../dist/registry.js';
import { worktrees } from '../scripts/fixture.mjs';
import { identify } from '../dist/identity.js';
import { rpcRequest } from '../dist/transport.js';

async function fixture(t,actions={}) {
  const trees=await worktrees('gibbon-lifecycle-');
  const counts={starts:0,stops:0};
  const run={pid:100,startIdentity:'launcher',logPath:'/tmp/lifecycle-test.log'};
  const api={start:async(service,env,log,onSpawn,current)=>{counts.starts++;onSpawn(run);return {owner:{pid:101,startIdentity:'listener',cwd:env.worktreePath,groupId:100},run,httpStatus:200};},stop:async()=>{counts.stops++;},...actions};
  let registry=new Registry(join(trees.directory,'state/registry.sqlite'),api);
  t.after(async()=>{registry.close();await trees.cleanup();});
  const call=async(method,params,key,actor='agent')=>(await registry.handle(rpcRequest(method,params,actor,key))).result;
  const a=await call('register_environment',{cwd:trees.main,registrationKey:'this-agent'});
  const params={environmentId:a.environment.id,url:'http://localhost:4317/',launch:{executable:process.execPath,args:['dev.js','--port','4317'],cwd:trees.main}};
  const {service}=await call('register_service',params);
  return {...trees,a,service,params,counts,api,call,get registry(){return registry;},restart(){registry.close();registry=new Registry(join(trees.directory,'state/registry.sqlite'),api);}};
}
const startParams=s=>({serviceId:s.id,generationId:s.generationId,launchId:s.launchId});
const removeParams=(f)=>{const env=f.registry.listStored().find(e=>e.id===f.a.environment.id);return {environmentId:env.id,expectedRevision:env.revision,services:f.registry.storedServices(env.id).map(s=>({id:s.id,generationId:s.generationId}))};};
test('launch recipes persist, require exact worktree identity, and are not writable by the browser',async t=>{
  const f=await fixture(t);
  assert.equal(f.service.launch.executable,process.execPath);
  const again=await f.call('register_service',{environmentId:f.a.environment.id,url:f.service.url});
  assert.equal(again.service.launchId,f.service.launchId);
  await assert.rejects(()=>f.call('register_service',{...f.params,launch:{...f.params.launch,cwd:f.other}}),e=>e.code==='INVALID_LAUNCH');
  await assert.rejects(()=>f.call('register_service',f.params,undefined,'browser'),e=>e.code==='PERMISSION_DENIED');
  await assert.rejects(()=>f.call('start_service',{...startParams(f.service),launchId:'another-command'}),e=>e.code==='CONFLICT');
});
test('start retries reserve one generation and one launch, with truthful pending and ready states',async t=>{
  let release;const gate=new Promise(r=>release=r);
  const f=await fixture(t);const start=f.api.start;
  f.api.start=async(...args)=>{await gate;return start(...args);};
  const params=startParams(f.service);
  const [first,retry]=await Promise.all([f.call('start_service',params,'one-start'),f.call('start_service',params,'one-start')]);
  assert.equal(first.service.generationId,retry.service.generationId);
  assert.notEqual(first.service.generationId,f.service.generationId);
  assert.equal(first.service.startup.status,'starting');
  await assert.rejects(()=>f.call('start_service',params),e=>e.code==='CONFLICT');
  release();await f.registry.settleActions();
  const ready=f.registry.storedServices(f.a.environment.id)[0];
  assert.equal(f.counts.starts,1);assert.equal(ready.owner.pid,101);assert.equal(ready.managedRun.pid,100);assert.equal(ready.startup,null);assert.equal(ready.health,'reachable');
});
test('failed starts keep their recipe and report failure instead of claiming a running preview',async t=>{
  const f=await fixture(t,{start:async()=>{throw Error('Port is occupied');}});
  await f.call('start_service',startParams(f.service));await f.registry.settleActions();
  const service=f.registry.storedServices(f.a.environment.id)[0];
  assert.equal(service.startup.status,'failed');assert.match(service.startup.error,/Port is occupied/);assert.equal(service.health,'unreachable');assert.equal(service.launchId,f.service.launchId);
});
test('stale removal snapshots stop nothing and pending removal prevents concurrent mutation',async t=>{
  let release;const gate=new Promise(r=>release=r);
  const f=await fixture(t,{stop:async()=>gate});
  const params=removeParams(f);
  await assert.rejects(()=>f.call('remove_environment',{...params,services:[]}),e=>e.code==='CONFLICT');
  const pending=await f.call('remove_environment',params,'remove-once');
  assert.equal(pending.environment.removal.status,'stopping');
  await assert.rejects(()=>f.call('register_environment',{cwd:f.main}),e=>e.code==='BUSY');
  await assert.rejects(()=>f.call('start_service',startParams(f.service)),e=>e.code==='BUSY');
  release();await f.registry.settleActions();
});
test('stop/remove preserves worktree files, survives retries, and suppresses discovery until explicit registration',async t=>{
  const f=await fixture(t);const marker=join(f.main,'keep-this.txt');await writeFile(marker,'keep');
  const identity=await identify(f.main), params=removeParams(f);
  await f.call('remove_environment',params,'remove-once');await f.registry.settleActions();
  assert.equal(f.counts.stops,1);assert.equal(f.registry.listStored().length,0);await access(marker);
  assert.equal((await f.call('remove_environment',params,'remove-once')).removed,true);
  f.registry.recordDiscovered(identity,{pid:777,startIdentity:'still-listening',cwd:identity.worktreePath},f.service.url,200);
  assert.equal(f.registry.listStored().length,0);
  const restored=await f.call('register_environment',{cwd:f.main,registrationKey:'new-agent'});
  assert.notEqual(restored.environment.id,f.a.environment.id);assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM ignored_environments').get().n,0);
});
test('stop failure keeps the entry visible and does not suppress later discovery',async t=>{
  const f=await fixture(t,{stop:async()=>{throw Error('Cannot verify owner');}});
  await f.call('remove_environment',removeParams(f));await f.registry.settleActions();
  const env=f.registry.listStored()[0];assert.equal(env.removal.status,'failed');assert.match(env.removal.error,/verify owner/);
  assert.equal(f.registry.storedServices(env.id).length,1);assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM ignored_environments').get().n,0);
});
test('helper restart records interrupted startup as failed while preserving its managed process metadata',async t=>{
  const f=await fixture(t);
  const data={...f.service,managedRun:{pid:500,startIdentity:'existing-launcher',logPath:'/tmp/old.log'},startup:{token:'pending',status:'starting',logPath:'/tmp/old.log'}};
  f.registry.db.prepare('UPDATE services SET data=? WHERE id=?').run(JSON.stringify(data),f.service.id);
  f.restart();
  const service=f.registry.storedServices(f.a.environment.id)[0];assert.equal(service.startup.status,'failed');assert.equal(service.managedRun.pid,500);
});
