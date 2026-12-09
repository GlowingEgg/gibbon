import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Registry } from '../dist/registry.js';
import { rpcRequest } from '../dist/transport.js';

export async function worktrees(prefix = 'gibbon-fixture-') {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  const main = join(directory, 'app'), other = join(directory, 'upload-fix');
  const git = (...args) => execFileSync('git', ['-C', main, ...args], { stdio: 'pipe' });
  await mkdir(main); git('init','-b','main');
  git('-c','user.name=Gibbon Fixture','-c','user.email=gibbon@example.invalid','commit','--allow-empty','-m','Fixture');
  git('worktree','add','-b','fix/uploads',other);
  return { directory, main, other, cleanup: () => rm(directory,{recursive:true,force:true}) };
}
export async function fixtureRegistry(options = {}) {
  const trees = await worktrees();
  const registry = new Registry(join(trees.directory, 'state/registry.sqlite'),options.actions);
  const call = async (method, params) => (await registry.handle(rpcRequest(method, params, 'agent'))).result;
  const a = await call('register_environment',{cwd:trees.main,suggestedName:'Redesign the dashboard',registrationKey:'fixture-a',harness:'claude'});
  const b = await call('register_environment',{cwd:trees.other,suggestedName:'Fix document uploads',registrationKey:'fixture-b',harness:'codex'});
  await call('register_service',{environmentId:a.environment.id,url:'http://localhost:4317/'});
  await call('register_service',{environmentId:b.environment.id,url:'http://localhost:4318/'});
  return { ...trees, registry, call, a, b, async cleanup(){registry.close();await trees.cleanup();} };
}
export async function startPreview(cwd, name, environmentId) {
  const child = spawn(process.execPath,[resolve('scripts/fixture-server.mjs'),name,environmentId],{cwd,stdio:['ignore','pipe','pipe']});
  let errors = ''; child.stderr.on('data', b => errors += b);
  const info = await new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error('Fixture server did not start.')),5000);
    const lines = createInterface({input:child.stdout});
    lines.once('line',line=>{clearTimeout(timer);lines.close();try{resolve(JSON.parse(line));}catch(e){reject(e);}});
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('exit',code=>{clearTimeout(timer);reject(Error(errors || `Fixture exited ${code}`));});
  });
  return { child, ...info, async stop(){if(child.exitCode !== null || child.signalCode !== null)return;const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} };
}
