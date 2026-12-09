import { spawn } from 'node:child_process';
import { access, mkdir, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, delimiter, resolve, isAbsolute, join } from 'node:path';
import { createConnection } from 'node:net';
import { identify, processIdentity, processGroup, verifiedOwner } from './identity.js';
import { inventoryListeners, httpStatus, type Listener } from './discovery.js';
import { Fault, targetPort } from './protocol.js';
import type { Environment, LaunchSpec, ManagedRun, Owner, Service } from './types.js';

export async function validateLaunch(spec: LaunchSpec, environment: Environment): Promise<LaunchSpec> {
  const cwd=await realpath(spec.cwd);
  if ((await identify(cwd)).identityKey!==environment.identityKey) throw new Fault('INVALID_LAUNCH','The start command must run inside this exact Git worktree.');
  await access(spec.executable,constants.X_OK);
  return { executable: resolve(spec.executable), args: [...spec.args], cwd };
}
export async function resolveExecutable(value: string, cwd: string): Promise<string> {
  const candidates=isAbsolute(value)?[value]:value.includes('/')?[resolve(cwd,value)]:(process.env.PATH??'').split(delimiter).filter(Boolean).map(dir=>join(dir,value));
  for (const candidate of candidates) {try {await access(candidate,constants.X_OK);return resolve(candidate);} catch { /* Try the next PATH entry. */ }}
  throw new Fault('INVALID_LAUNCH',`Cannot find an executable for ${value}. Supply its absolute path.`);
}

function portBusy(url: string): Promise<boolean> {
  const target=new URL(url);
  return new Promise((resolve,reject)=>{
    const socket=createConnection({host:target.hostname.replace(/^\[|\]$/g,''),port:Number(targetPort(url))});
    socket.setTimeout(1000,()=>socket.destroy(new Error('Cannot determine whether the preview port is free.')));
    socket.once('connect',()=>{socket.destroy();resolve(true);});
    socket.once('error',error=>{socket.destroy();if ((error as NodeJS.ErrnoException).code==='ECONNREFUSED') resolve(false); else reject(error);});
  });
}

async function spawnSaved(spec: LaunchSpec, logPath: string): Promise<ManagedRun> {
  await mkdir(dirname(logPath),{recursive:true,mode:0o700});
  const log=await open(logPath,'a',0o600);
  try {
    const child=spawn(spec.executable,spec.args,{cwd:spec.cwd,shell:false,detached:true,env:{...process.env,PATH:[dirname(spec.executable),dirname(process.execPath),process.env.PATH??'/usr/bin:/bin'].join(delimiter)},stdio:['ignore',log.fd,log.fd]});
    await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    child.unref();
    const pid=child.pid!, startIdentity=await processIdentity(pid);
    if (!startIdentity) { child.kill('SIGTERM'); throw new Fault('START_FAILED','The start command exited before its process could be verified. See its log.'); }
    return {pid,startIdentity,logPath};
  } finally {await log.close();}
}

export interface ProcessIO {
  listeners(): Promise<Listener[]>;
  verify(pid: number,url: string,worktree: string): Promise<Owner|null>;
  identity(pid: number): Promise<string|null>;
  group(pid: number): Promise<number|null>;
  alive(pid: number): Promise<boolean>;
  busy(url: string): Promise<boolean>;
  http(url: string): Promise<number|null>;
  launch(spec: LaunchSpec,logPath: string): Promise<ManagedRun>;
  signal(pid: number): void;
  wait(ms: number): Promise<void>;
  now(): number;
}
const realIO: ProcessIO={listeners:inventoryListeners,verify:verifiedOwner,identity:processIdentity,group:processGroup,alive:async pid=>{try {process.kill(pid,0);return true;} catch(error) {if ((error as NodeJS.ErrnoException).code==='ESRCH') return false;throw error;}},busy:portBusy,http:httpStatus,launch:spawnSaved,signal:pid=>process.kill(pid,'SIGTERM'),wait:ms=>new Promise(r=>setTimeout(r,ms)),now:Date.now};
export interface StartResult { owner: Owner; run: ManagedRun|null; httpStatus: number }
export interface ServiceActions {
  start(service: Service, environment: Environment, logPath: string, onSpawn: (run: ManagedRun)=>void, current: ()=>void): Promise<StartResult>;
  stop(services: Service[], environment: Environment): Promise<void>;
}
type StopPlan={target:number; proofs:{pid:number;identity:string}[]};

export class ProcessActions implements ServiceActions {
  constructor(private io: ProcessIO=realIO,private startupTimeout=30_000,private stopTimeout=4000) {}
  async start(service: Service, environment: Environment, logPath: string, onSpawn: (run: ManagedRun)=>void, current: ()=>void): Promise<StartResult> {
    if (!service.launch) throw new Fault('NO_LAUNCH_COMMAND','Ask the agent to register this server’s start command first.');
    const spec=await validateLaunch(service.launch,environment);
    current();
    const existing=(await this.io.listeners()).filter(l=>String(l.port)===targetPort(service.url));
    for (const listener of existing) {
      const owner=await this.io.verify(listener.pid,service.url,environment.worktreePath);
      if (owner) {
        const status=await this.io.http(service.url);
        const confirmed=await this.io.verify(listener.pid,service.url,environment.worktreePath);
        if (status!==null && confirmed?.startIdentity===owner.startIdentity) {
          current();
          return {owner:confirmed,httpStatus:status,run:service.managedRun && owner.groupId===service.managedRun.pid?service.managedRun:null};
        }
      }
    }
    if (existing.length || await this.io.busy(service.url)) throw new Fault('PORT_IN_USE',`Port ${targetPort(service.url)} is occupied. No duplicate server was started.`);
    if (service.managedRun && await this.io.identity(service.managedRun.pid)===service.managedRun.startIdentity) throw new Fault('ALREADY_RUNNING','The saved server process is still running. Check its log before starting another.');
    current();
    let run: ManagedRun|null=null;
    try {
      run=await this.io.launch(spec,logPath); onSpawn(run);
      const deadline=this.io.now()+this.startupTimeout;
      while (this.io.now()<deadline) {
        current();
        const listeners=(await this.io.listeners()).filter(l=>String(l.port)===targetPort(service.url));
        for (const listener of listeners) {
          const owner=await this.io.verify(listener.pid,service.url,environment.worktreePath);
          // npm/pnpm/framework launchers fork. Only this detached process group may
          // satisfy the start, even if another process from this worktree wins the port.
          if (!owner || owner.groupId!==run.pid) continue;
          const status=await this.io.http(service.url);
          const confirmed=await this.io.verify(listener.pid,service.url,environment.worktreePath);
          if (status!==null && confirmed?.startIdentity===owner.startIdentity && confirmed.groupId===run.pid) {
            current(); return {owner:confirmed,run,httpStatus:status};
          }
        }
        await this.io.wait(300);
      }
      throw new Fault('START_FAILED','The command did not provide the registered HTTP preview within 30 seconds. Check its log and port arguments.');
    } catch(error) {
      // Helper restarts and metadata pruning must not terminate preview processes.
      const code=error instanceof Fault?error.code:'';
      if (run && !['HELPER_CLOSED','OPERATION_CANCELLED'].includes(code) && await this.io.identity(run.pid)===run.startIdentity) {
        try {this.io.signal(-run.pid);} catch { /* Preserve the original startup diagnostic. */ }
      }
      throw error;
    }
  }

  async stop(services: Service[],environment: Environment): Promise<void> {
    if ((await identify(environment.worktreePath)).identityKey!==environment.identityKey) throw new Fault('INVALID_WORKTREE','This worktree changed before its servers could be stopped.');
    if (!services.length) return;
    const inventory=await this.io.listeners(), plans=new Map<number,StopPlan>();
    // Preflight every service before signaling any: inaccessible ownership must not
    // turn an unverified port or a reused PID into a process-stop target.
    for (const service of services) {
      const listeners=inventory.filter(l=>String(l.port)===targetPort(service.url));
      const run=service.managedRun;
      const leaderMatches=!!run && await this.io.identity(run.pid)===run.startIdentity;
      let matched=false;
      for (const listener of listeners) {
        const owner=await this.io.verify(listener.pid,service.url,environment.worktreePath);
        if (!owner) continue;
        matched=true;
        const target=run && owner.groupId===run.pid?-run.pid:owner.pid;
        const plan=plans.get(target)??{target,proofs:[]};
        plan.proofs.push({pid:owner.pid,identity:owner.startIdentity});
        if (target<0 && leaderMatches) plan.proofs.push({pid:run!.pid,identity:run!.startIdentity});
        plans.set(target,plan);
      }
      if (listeners.length && !matched) {
        const oldIdentity=service.owner?await this.io.identity(service.owner.pid):null;
        const originalGone=!!service.owner && ((oldIdentity!==null && oldIdentity!==service.owner.startIdentity) || !await this.io.alive(service.owner.pid));
        if (!originalGone) throw new Fault('OWNER_UNVERIFIED',`Cannot verify the server on port ${targetPort(service.url)}. Nothing has been removed.`);
        // The registered process is provably gone. Leave whoever reused its port
        // untouched and permit removing only the obsolete registration.
      }
      if (!listeners.length && leaderMatches) plans.set(-run!.pid,{target:-run!.pid,proofs:[{pid:run!.pid,identity:run!.startIdentity}]});
    }
    for (const plan of plans.values()) {
      const matches=await Promise.all(plan.proofs.map(async p=>await this.io.identity(p.pid)===p.identity && (plan.target>0 || await this.io.group(p.pid)===-plan.target)));
      const remains=async()=> (await Promise.all(plan.proofs.map(async p=>{
        if (!await this.io.alive(p.pid)) return false;
        const current=await this.io.identity(p.pid);
        return current===null || current===p.identity;
      }))).some(Boolean);
      if (!matches.some(Boolean)) {
        if (await remains()) throw new Fault('OWNER_UNVERIFIED','The process changed or its identity is unavailable. No signal was sent to it.');
        continue;
      }
      // A surviving group member's start identity is also a valid anchor after the
      // original launcher exits; its group ID was verified during preflight.
      try {this.io.signal(plan.target);} catch(error) {if ((error as NodeJS.ErrnoException).code!=='ESRCH') throw error;}
      const deadline=this.io.now()+this.stopTimeout;
      while (this.io.now()<deadline && await remains()) await this.io.wait(100);
      if (await remains()) throw new Fault('STOP_FAILED','A server did not exit after SIGTERM. The entry was kept so you can retry.');
    }
    // Catch a watcher immediately respawning the same worktree's server.
    await this.io.wait(400);
    const remaining=await this.io.listeners();
    for (const service of services) for (const listener of remaining.filter(l=>String(l.port)===targetPort(service.url))) {
      if (await this.io.verify(listener.pid,service.url,environment.worktreePath)) throw new Fault('STOP_FAILED','A server restarted after stopping. Its entry was kept. Stop the parent watcher and retry.');
    }
  }
}
