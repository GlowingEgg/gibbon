// Run in a normal macOS terminal: real detached process groups, HTTP, lsof, stop/remove.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { join,resolve } from 'node:path';
import { writeFile,access } from 'node:fs/promises';
import { Registry } from '../dist/registry.js';
import { ProcessActions } from '../dist/service-actions.js';
import { identify } from '../dist/identity.js';
import { rpcRequest } from '../dist/transport.js';
import { worktrees } from './fixture.mjs';
const trees=await worktrees('gibbon-live-services-');
const registry=new Registry(join(trees.directory,'state/registry.sqlite'));
const call=async(method,params,key)=>(await registry.handle(rpcRequest(method,params,'agent',key))).result;
let a;
try {
  const free=createServer();await new Promise((resolve,reject)=>{free.once('error',reject);free.listen(0,'127.0.0.1',resolve);});
  const port=free.address().port;await new Promise(r=>free.close(r));
  a=await call('register_environment',{cwd:trees.main,registrationKey:'live-lifecycle'});
  const marker=join(trees.main,'keep-worktree.txt');await writeFile(marker,'Must survive removal.');
  const {service}=await call('register_service',{environmentId:a.environment.id,url:`http://127.0.0.1:${port}/`,launch:{executable:process.execPath,args:[resolve('scripts/managed-fixture.mjs'),String(port),'--fork'],cwd:trees.main}});
  const pending=await call('start_service',{serviceId:service.id,generationId:service.generationId,launchId:service.launchId},'live-start');
  assert.equal(pending.service.startup.status,'starting');await registry.settleActions();
  const ready=registry.storedServices(a.environment.id)[0];
  assert.equal(ready.startup,null,JSON.stringify(ready.startup));assert.equal(ready.health,'reachable');assert.equal(ready.owner.groupId,ready.managedRun.pid);assert.notEqual(ready.owner.pid,ready.managedRun.pid);
  assert.equal(await (await fetch(ready.url)).text(),'Managed Gibbon fixture');
  await call('start_service',{serviceId:ready.id,generationId:ready.generationId,launchId:ready.launchId},'reuse-current');await registry.settleActions();
  const reused=registry.storedServices(a.environment.id)[0];assert.equal(reused.managedRun.pid,ready.managedRun.pid);
  const env=registry.listStored().find(e=>e.id===a.environment.id);
  await call('remove_environment',{environmentId:env.id,expectedRevision:env.revision,services:[{id:reused.id,generationId:reused.generationId}]},'live-remove');await registry.settleActions();
  assert.equal(registry.listStored().length,0);await access(marker);
  registry.recordDiscovered(await identify(trees.main),ready.owner,ready.url,200);assert.equal(registry.listStored().length,0);
  console.log('Passed: saved command → detached launcher/framework child → verified HTTP → reuse without duplication → verified group stop → remove without deleting worktree files → suppression of rediscovery.');
} finally {
  for(const env of registry.listStored()) {
    try {await new ProcessActions().stop(registry.storedServices(env.id),env);} catch(error) {console.error('Fixture cleanup:',error.message);}
  }
  registry.close();await trees.cleanup();
}
