// Real process/Unix-socket/Chrome-framing round trip. No browser or personal config changes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { worktrees, startPreview } from './fixture.mjs';
import { encodeFrame, FrameReader, extensionId } from '../dist/native.js';
import { rpcRequest } from '../dist/transport.js';
const trees=await worktrees('gibbon-smoke-');
process.env.GIBBON_HOME=join(trees.directory,'registry');
const {call}=await import('../dist/transport.js');
const helper=()=>spawn(process.execPath,['--disable-warning=ExperimentalWarning',resolve('dist/cli.js'),'daemon','serve'],{env:process.env,stdio:['ignore','ignore','pipe']});
let daemon=helper();let helperError='';daemon.stderr.on('data',b=>helperError+=b);const servers=[];
async function ready() {
  for(let i=0;i<30;i++) { try {await call('ping',{}, {autoStart:false});return;}catch{} if(daemon.exitCode!==null)throw Error(helperError);await new Promise(r=>setTimeout(r,100)); }
  throw Error(helperError || 'Helper startup timed out.');
}
async function native(request) {
  const host=spawn(process.execPath,['--disable-warning=ExperimentalWarning',resolve('dist/cli.js'),'native-host',`chrome-extension://${extensionId()}/`],{env:process.env,stdio:['pipe','pipe','pipe']});
  const chunks=[];host.stdout.on('data',b=>chunks.push(b));host.stdin.end(encodeFrame(request));
  const [code]=await once(host,'exit');assert.equal(code,0);
  const frames=new FrameReader().push(Buffer.concat(chunks));assert.equal(frames.length,1);assert.equal(frames[0].ok,true);return frames[0].result;
}
try {
 await ready();
 const a=await call('register_environment',{cwd:trees.main,suggestedName:'Dashboard',registrationKey:'a'});
 const b=await call('register_environment',{cwd:trees.other,suggestedName:'Uploads',registrationKey:'b'});
 for(const registration of [a,b]) {const server=await startPreview(registration.environment.worktreePath,registration.environment.effectiveName,registration.environment.id);servers.push(server);await call('register_service',{environmentId:registration.environment.id,url:server.url,ownerPid:server.pid});}
 await call('get_context',{cwd:trees.main}); await call('get_context',{cwd:trees.other});
 const list=await native(rpcRequest('list_environments',{}));assert.equal(list.environments.filter(e=>[trees.main,trees.other].includes(e.worktreePath)).length,2);
 const target=list.environments.find(e=>e.id===a.environment.id);
 assert.equal(target.services[0].verification,'verified');assert.equal(target.services[0].health,'reachable');
 const renamed=await native(rpcRequest('rename_environment',{environmentId:target.id,name:'Browser renamed this',expectedRevision:target.revision}));
 daemon.kill('SIGTERM');await once(daemon,'exit');daemon=helper();daemon.stderr.on('data',b=>helperError+=b);await ready();
 const context=await call('get_context',{cwd:trees.main,bindingId:a.binding.id});assert.equal(context.environment.effectiveName,'Browser renamed this');assert.ok(context.events.some(e=>e.id===renamed.eventId));
 assert.ok(!(await call('read_events',{bindingId:b.binding.id})).events.some(e=>e.id===renamed.eventId));
 await call('acknowledge_events',{bindingId:a.binding.id,eventIds:[renamed.eventId]});
 assert.ok(!(await call('read_events',{bindingId:a.binding.id})).events.some(e=>e.id===renamed.eventId));
 console.log('Passed: two live worktrees → native bridge rename → helper restart → exact agent inbox → acknowledgment.');
} finally {for(const server of servers)await server.stop();if(daemon.exitCode===null && daemon.signalCode===null){const done=once(daemon,'exit');daemon.kill('SIGTERM');await done;}await trees.cleanup();}
