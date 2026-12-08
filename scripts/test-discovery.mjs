// A normal-terminal check of maintenance without explicit registration or an open picker.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { worktrees, startPreview } from './fixture.mjs';
const trees=await worktrees('gibbon-live-discovery-');
process.env.GIBBON_HOME=join(trees.directory,'registry');
const {call,restartDaemon}=await import('../dist/transport.js');
const daemon=spawn(process.execPath,['--disable-warning=ExperimentalWarning',resolve('dist/cli.js'),'daemon','serve'],{env:process.env,stdio:['ignore','ignore','pipe']});
let stderr='', restartedPid=null;
daemon.stderr.on('data',b=>stderr+=b);
const servers=[];
async function until(read, predicate, label, timeout=45000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {
    if(daemon.exitCode!==null && !restartedPid) throw Error(stderr || 'Helper exited.');
    let value;try{value=await read();}catch{}
    if(value!==undefined && predicate(value))return value;
    await new Promise(r=>setTimeout(r,250));
  }
  throw Error(`Timed out: ${label}\n${stderr}`);
}
function stored() {
  const db=new DatabaseSync(join(process.env.GIBBON_HOME,'registry.sqlite'),{readOnly:true});
  try {
    const envs=db.prepare('SELECT data FROM environments').all().map(r=>JSON.parse(r.data)).filter(e=>[trees.main,trees.other].includes(e.worktreePath));
    return envs.map(e=>({...e,services:db.prepare('SELECT data FROM services WHERE environment_id=?').all(e.id).map(r=>JSON.parse(r.data)),bindings:db.prepare('SELECT COUNT(*) n FROM bindings WHERE environment_id=?').get(e.id).n}));
  } finally {db.close();}
}
try {
  await until(()=>call('ping',{}, {autoStart:false}),()=>true,'helper startup',5000);
  for(const cwd of [trees.main,trees.other]) servers.push(await startPreview(cwd,'Automatic preview','not-registered'));
  const discovered=await until(stored,envs=>envs.length===2 && envs.every(e=>e.services.length===1),'two automatic registrations');
  for(const e of discovered) {assert.equal(e.bindings,0);assert.equal(e.services[0].discovered,true);assert.equal(e.services[0].verification,'verified');assert.equal(e.services[0].health,'reachable');}
  const oldPid=(await call('ping',{}, {autoStart:false})).pid;
  await restartDaemon();restartedPid=(await call('ping',{}, {autoStart:false})).pid;
  assert.notEqual(restartedPid,oldPid);
  for(const server of servers) assert.equal((await fetch(server.url)).status,200);
  await servers[0].stop();
  await until(stored,envs=>!envs.some(e=>e.worktreePath===trees.main),'exited automatic listener cleanup');
  execFileSync('git',['-C',trees.main,'worktree','remove',trees.other]);
  await until(stored,envs=>!envs.some(e=>e.worktreePath===trees.other),'missing worktree cleanup');
  assert.equal((await fetch(servers[1].url)).status,200);
  console.log('Passed: automatic discovery without bindings/picker requests, safe helper restart preserving previews, listener disappearance, and missing-worktree cleanup without stopping its process.');
} finally {
  for(const server of servers)await server.stop();
  if(restartedPid) {process.kill(restartedPid,'SIGTERM');await new Promise(r=>setTimeout(r,300));}
  else if(daemon.exitCode===null && daemon.signalCode===null) {const done=once(daemon,'exit');daemon.kill('SIGTERM');await done;}
  await trees.cleanup();
}
