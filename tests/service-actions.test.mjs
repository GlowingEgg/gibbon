import test from 'node:test';
import assert from 'node:assert/strict';
import { ProcessActions, validateLaunch } from '../dist/service-actions.js';
import { worktrees } from '../scripts/fixture.mjs';
import { identify } from '../dist/identity.js';

async function fixture(t) {
  const trees=await worktrees('gibbon-actions-');t.after(()=>trees.cleanup());
  const env={...await identify(trees.main),id:'environment'};
  let time=0,listeners=[],launches=0;
  const identities=new Map(),owners=new Map(),groups=new Map(),signals=[],argv=[];
  const io={
    listeners:async()=>listeners,
    verify:async pid=>owners.get(pid)??null,
    identity:async pid=>identities.get(pid)??null,
    group:async pid=>groups.get(pid)??null,
    alive:async pid=>identities.has(pid),
    busy:async()=>false,http:async()=>200,
    launch:async spec=>{
      launches++;argv.push(spec);identities.set(100,'launcher');groups.set(100,100);
      identities.set(101,'listener');groups.set(101,100);
      owners.set(101,{pid:101,startIdentity:'listener',cwd:env.worktreePath,groupId:100});
      listeners=[{pid:101,port:4317,host:'127.0.0.1'}];
      return {pid:100,startIdentity:'launcher',logPath:'/tmp/test-start.log'};
    },
    signal:target=>{signals.push(target);for(const [pid,group] of groups)if(pid===target || group===-target){identities.delete(pid);owners.delete(pid);}listeners=listeners.filter(l=>identities.has(l.pid));},
    wait:async ms=>{time+=ms;},now:()=>time,
  };
  const service={id:'service',generationId:'generation',environmentId:env.id,url:'http://localhost:4317/',launch:{executable:process.execPath,args:['script.js','literal $(touch should-not-run)'],cwd:env.worktreePath}};
  return {...trees,env,io,service,identities,owners,groups,signals,argv,get launches(){return launches;},setListeners(value){listeners=value;}};
}
test('saved argv is passed literally and forked framework listeners must belong to the launched process group',async t=>{
  const f=await fixture(t);let spawned;
  const result=await new ProcessActions(f.io,1000).start(f.service,f.env,'/tmp/start.log',run=>spawned=run,()=>{});
  assert.equal(f.launches,1);assert.deepEqual(f.argv[0].args,f.service.launch.args);
  assert.equal(spawned.pid,100);assert.equal(result.owner.pid,101);assert.equal(result.owner.groupId,100);
});
test('occupied ports do not launch duplicates, while an already verified healthy preview can be reused',async t=>{
  const f=await fixture(t);
  f.setListeners([{pid:999,port:4317,host:'127.0.0.1'}]);
  await assert.rejects(()=>new ProcessActions(f.io).start(f.service,f.env,'/tmp/log',()=>{},()=>{}),e=>e.code==='PORT_IN_USE');
  assert.equal(f.launches,0);
  f.owners.set(999,{pid:999,startIdentity:'existing',cwd:f.env.worktreePath,groupId:999});
  const result=await new ProcessActions(f.io).start(f.service,f.env,'/tmp/log',()=>{},()=>{});
  assert.equal(result.owner.pid,999);assert.equal(f.launches,0);
});
test('startup never adopts a competing listener outside the owned process group',async t=>{
  const f=await fixture(t), launch=f.io.launch;
  f.io.launch=async spec=>{const run=await launch(spec);f.owners.get(101).groupId=777;return run;};
  await assert.rejects(()=>new ProcessActions(f.io,500).start(f.service,f.env,'/tmp/log',()=>{},()=>{}),e=>e.code==='START_FAILED');
  assert.deepEqual(f.signals,[-100]);
});
test('launch cwd must identify this exact worktree and a missing recipe cannot execute anything',async t=>{
  const f=await fixture(t);
  await assert.rejects(()=>validateLaunch({...f.service.launch,cwd:f.other},f.env),e=>e.code==='INVALID_LAUNCH');
  await assert.rejects(()=>new ProcessActions(f.io).start({...f.service,launch:null},f.env,'/tmp/log',()=>{},()=>{}),e=>e.code==='NO_LAUNCH_COMMAND');
  assert.equal(f.launches,0);
});
test('stop targets a Gibbon-owned process group, but only the listener PID for an external server',async t=>{
  const f=await fixture(t);const run=await f.io.launch(f.service.launch);
  await new ProcessActions(f.io).stop([{...f.service,owner:f.owners.get(101),managedRun:run}],f.env);
  assert.deepEqual(f.signals,[-100]);
  f.identities.set(200,'external');f.groups.set(200,55);f.owners.set(200,{pid:200,startIdentity:'external',cwd:f.env.worktreePath,groupId:55});
  f.setListeners([{pid:200,port:4317,host:'127.0.0.1'}]);
  await new ProcessActions(f.io).stop([{...f.service,owner:f.owners.get(200)}],f.env);
  assert.deepEqual(f.signals,[-100,200]);assert.ok(!f.signals.includes(-55));
});
test('PID reuse and a port now owned by another worktree never produce a signal to that process',async t=>{
  const f=await fixture(t);
  f.identities.set(201,'replacement');f.groups.set(201,201);f.setListeners([{pid:201,port:4317,host:'127.0.0.1'}]);
  await new ProcessActions(f.io).stop([{...f.service,owner:{pid:201,startIdentity:'original',cwd:f.env.worktreePath}}],f.env);
  assert.deepEqual(f.signals,[]);assert.equal(f.identities.get(201),'replacement');
});
test('unavailable ownership preflights all servers before signaling any of them',async t=>{
  const f=await fixture(t);
  f.identities.set(200,'known');f.owners.set(200,{pid:200,startIdentity:'known',cwd:f.env.worktreePath});
  f.setListeners([{pid:200,port:4317,host:'127.0.0.1'},{pid:999,port:4318,host:'127.0.0.1'}]);
  await assert.rejects(()=>new ProcessActions(f.io).stop([f.service,{...f.service,url:'http://localhost:4318/'}],f.env),e=>e.code==='OWNER_UNVERIFIED');
  assert.deepEqual(f.signals,[]);
});
test('process inspection failure after SIGTERM cannot be interpreted as a successful stop',async t=>{
  const f=await fixture(t);const run=await f.io.launch(f.service.launch);
  f.io.signal=target=>{f.signals.push(target);f.io.identity=async()=>null;};
  await assert.rejects(()=>new ProcessActions(f.io,1000,300).stop([{...f.service,owner:f.owners.get(101),managedRun:run}],f.env),e=>e.code==='STOP_FAILED');
  assert.deepEqual(f.signals,[-100]);
});
test('a group change between preflight and signaling does not terminate the old group',async t=>{
  const f=await fixture(t);await f.io.launch(f.service.launch);f.groups.set(101,777);
  await assert.rejects(()=>new ProcessActions(f.io).stop([{...f.service,owner:f.owners.get(101),managedRun:{pid:100,startIdentity:'different-launcher'}}],f.env),e=>e.code==='OWNER_UNVERIFIED');
  assert.deepEqual(f.signals,[]);
});
