import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Registry } from '../dist/registry.js';
import { Discovery, parseListeners } from '../dist/discovery.js';
import { identify } from '../dist/identity.js';
import { worktrees } from '../scripts/fixture.mjs';
import { rpcRequest } from '../dist/transport.js';

async function fixture(t) {
  const trees = await worktrees('gibbon-discovery-');
  const registry = new Registry(join(trees.directory,'state/db'));
  t.after(async()=>{registry.close();await trees.cleanup();});
  const a = await identify(trees.main), b = await identify(trees.other);
  const listeners = [{pid:101,port:4101,host:'127.0.0.1'},{pid:102,port:4102,host:'[::1]'}];
  const paths = new Map([[101,a.worktreePath],[102,b.worktreePath]]);
  const io = {
    inventory:async()=>listeners,
    cwd:async pid=>paths.get(pid)??null,
    identify,
    verify:async(pid,url,path)=>paths.get(pid)===path ? {pid,cwd:path,startIdentity:`start-${pid}`} : null,
    http:async()=>200,
  };
  const call = async(method,params,key)=>(await registry.handle(rpcRequest(method,params,'agent',key))).result;
  return { ...trees,registry,a,b,listeners,io,call };
}

test('listener inventory parses numeric loopback/wildcard endpoints and collapses dual-stack listeners',()=>{
  assert.deepEqual(parseListeners('p1\nf1\ntIPv6\nn*:3000\nf2\ntIPv4\nn127.0.0.1:3000\np2\ntIPv6\nn[::1]:4000\np3\nn192.168.1.5:5000\np4\nnexample.com:6000\np5\nn*:65536\n'),[
    {pid:1,port:3000,host:'127.0.0.1'}, {pid:2,port:4000,host:'[::1]'},
  ]);
  assert.deepEqual(parseListeners('p5\ntIPv6\nn*:5000\n'),[{pid:5,port:5000,host:'[::1]'}]);
});

test('discovery registers exact worktrees with HTTP evidence, no bindings, and no retry-cache growth',async t=>{
  const f=await fixture(t), discovery=new Discovery(f.registry,f.io);
  await discovery.scan();
  const envs=f.registry.listStored(); assert.equal(envs.length,2);
  assert.equal(envs[0].projectKey,envs[1].projectKey);
  for (const env of envs) {
    const service=f.registry.storedServices(env.id)[0];
    assert.equal(service.discovered,true); assert.equal(service.health,'reachable'); assert.equal(service.verification,'verified');
    assert.equal(service.owner.cwd,env.worktreePath);
    assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM bindings WHERE environment_id=?').get(env.id).n,0);
  }
  const a=envs.find(e=>e.identityKey===f.a.identityKey), service=f.registry.storedServices(a.id)[0];
  await f.call('rename_environment',{environmentId:a.id,name:'Pinned by user',expectedRevision:a.revision});
  const events=f.registry.db.prepare('SELECT COUNT(*) n FROM events').get().n;
  const requests=f.registry.db.prepare('SELECT COUNT(*) n FROM requests').get().n;
  await discovery.scan();
  assert.equal(f.registry.listStored().find(e=>e.id===a.id).alias,'Pinned by user');
  assert.equal(f.registry.storedServices(a.id)[0].generationId,service.generationId);
  assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM events').get().n,events);
  assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM requests').get().n,requests);
});

test('manual registration adopts discoveries and survives inventory cleanup without duplicate servers',async t=>{
  const f=await fixture(t), discovery=new Discovery(f.registry,f.io);
  await discovery.scan();
  const registered=await f.call('register_environment',{cwd:f.main,registrationKey:'this-session',suggestedName:'Task'});
  const initial=f.registry.storedServices(registered.environment.id)[0];
  const manual=await f.call('register_service',{environmentId:registered.environment.id,url:'http://localhost:4101/',ownerPid:101});
  assert.equal(manual.service.id,initial.id);
  assert.equal(manual.service.discovered,false);
  assert.equal(manual.service.serviceKey,'web');
  assert.equal(f.registry.storedServices(registered.environment.id).length,1);
  await discovery.scan();
  assert.equal(f.registry.storedServices(registered.environment.id).length,1);
  f.listeners.length=0;
  await discovery.scan();
  assert.equal(f.registry.listStored().length,1);
  assert.equal(f.registry.listStored()[0].id,registered.environment.id);
  assert.equal(f.registry.storedServices(registered.environment.id)[0].id,manual.service.id);
});

test('failed inventory preserves discoveries and non-HTTP or unverified listeners never register',async t=>{
  const f=await fixture(t);
  await new Discovery(f.registry,f.io).scan();
  await new Discovery(f.registry,{...f.io,inventory:async()=>{throw Error('Permission denied');}}).scan();
  assert.equal(f.registry.listStored().length,2);
  assert.match(f.registry.discoveryStatus.error,/Permission denied/);
  f.registry.pruneDiscoveredServices(new Set());
  await new Discovery(f.registry,{...f.io,http:async()=>null}).scan();
  assert.equal(f.registry.listStored().length,0);
  await new Discovery(f.registry,{...f.io,verify:async()=>null}).scan();
  assert.equal(f.registry.listStored().length,0);
  let count=0;
  await new Discovery(f.registry,{...f.io,verify:async(pid,url,path)=>({pid,cwd:path,startIdentity:`changed-${count++}`})}).scan();
  assert.equal(f.registry.listStored().length,0);
});

test('bounded batches rotate fairly and concurrent maintenance calls share a scan',async t=>{
  const f=await fixture(t);
  let inventories=0;const seen=[];
  const discovery=new Discovery(f.registry,{...f.io,inventory:async()=>{inventories++;return f.listeners;},cwd:async pid=>{seen.push(pid);return f.io.cwd(pid);}},1);
  await Promise.all([discovery.scan(),discovery.scan(),discovery.scan()]);
  assert.equal(inventories,1); assert.deepEqual(seen,[101]);
  await discovery.scan(); assert.deepEqual(seen,[101,102]);
  discovery.stop(); await discovery.scan(); assert.equal(inventories,2);
});

test('default HTTP and HTTPS ports remain distinct during discovery and explicit adoption',async t=>{
  const f=await fixture(t), owner={pid:101,cwd:f.a.worktreePath,startIdentity:'start-101'};
  f.registry.recordDiscovered(f.a,owner,'http://127.0.0.1:80/',200);
  f.registry.recordDiscovered(f.a,owner,'https://127.0.0.1:443/',200);
  const env=f.registry.listStored()[0];
  assert.deepEqual(new Set(f.registry.storedServices(env.id).map(s=>s.serviceKey)),new Set(['auto-80','auto-443']));
  await f.call('register_service',{environmentId:env.id,url:'http://localhost:80/'});
  assert.equal(f.registry.storedServices(env.id).length,2);
  assert.equal(f.registry.storedServices(env.id).filter(s=>s.discovered).length,1);
});

test('a reused listener in another verified worktree replaces only its old automatic metadata',async t=>{
  const f=await fixture(t), owner={pid:101,cwd:f.a.worktreePath,startIdentity:'old-start'};
  f.registry.recordDiscovered(f.a,owner,'http://127.0.0.1:4101/',200);
  const first=f.registry.listStored()[0];
  f.registry.recordDiscovered(f.b,{...owner,cwd:f.b.worktreePath,startIdentity:'new-start'},'http://127.0.0.1:4101/',200);
  const remaining=f.registry.listStored();
  assert.equal(remaining.length,1); assert.notEqual(remaining[0].id,first.id);
  assert.equal(remaining[0].identityKey,f.b.identityKey);
});
