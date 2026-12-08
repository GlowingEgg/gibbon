import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { identify, verifiedOwner } from './identity.js';
import type { Identity, Owner } from './types.js';
import type { Registry } from './registry.js';

const exec = promisify(execFile);
const command = async (args: string[]) => (await exec('/usr/sbin/lsof', args, { timeout: 2000, maxBuffer: 1024*1024 })).stdout;
export interface Listener { pid: number; port: number; host: string }
export const listenerKey = (l: Pick<Listener, 'pid' | 'port'>) => `${l.pid}:${l.port}`;
export function parseListeners(output: string): Listener[] {
  let pid = 0;
  let family = '';
  const listeners = new Map<string, Listener>();
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) { pid = Number(line.slice(1)); family = ''; }
    if (line.startsWith('t')) family = line.slice(1);
    if (!line.startsWith('n') || !Number.isSafeInteger(pid) || pid <= 0) continue;
    const match = /^(\*|0\.0\.0\.0|127\.0\.0\.1|\[::\]|\[::1\]|::1):([0-9]+)$/.exec(line.slice(1));
    if (!match) continue;
    const port = Number(match[2]);
    if (port < 1 || port > 65535) continue;
    const host = match[1]!.includes('::') || (match[1]==='*' && family==='IPv6') ? '[::1]' : '127.0.0.1';
    const listener = { pid, port, host };
    const key = listenerKey(listener);
    if (!listeners.has(key) || host === '127.0.0.1') listeners.set(key, listener);
  }
  return [...listeners.values()];
}
export async function inventoryListeners(): Promise<Listener[]> {
  if (process.platform !== 'darwin' || !process.getuid) throw Error('Automatic listener discovery requires macOS.');
  try { return parseListeners(await command(['-nP', '-a', '-u', String(process.getuid()), '-iTCP', '-sTCP:LISTEN', '-Fptn'])); }
  catch(error) {
    // lsof uses exit 1 for an empty inventory. Other errors must never prune state.
    const e = error as { code?: number; stdout?: string; stderr?: string };
    if (e.code === 1 && !e.stdout && !e.stderr) return [];
    throw error;
  }
}
async function listenerCwd(pid: number): Promise<string | null> {
  try { return (await command(['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fn'])).split('\n').find(l=>l.startsWith('n'))?.slice(1) ?? null; }
  catch { return null; }
}
export async function httpStatus(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(700) });
    await response.body?.cancel();
    return response.status;
  } catch { return null; }
}
export interface DiscoveryIO {
  inventory(): Promise<Listener[]>;
  cwd(pid: number): Promise<string | null>;
  identify(cwd: string): Promise<Identity>;
  verify(pid: number, url: string, worktreePath: string): Promise<Owner | null>;
  http(url: string): Promise<number | null>;
}
const defaults: DiscoveryIO = { inventory: inventoryListeners, cwd: listenerCwd, identify, verify: verifiedOwner, http: httpStatus };
export class Discovery {
  private cursor = 0;
  private running: Promise<void> | null = null;
  private stopped = false;
  constructor(private registry: Registry, private io: DiscoveryIO = defaults, private batchSize = 24) {}
  stop() { this.stopped = true; }
  scan(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.run().finally(()=>{this.running=null;});
    return this.running;
  }
  private async run() {
    this.registry.pruneMissing();
    let listeners: Listener[];
    try { listeners = await this.io.inventory(); }
    catch(error) {
      if (!this.stopped) this.registry.discoveryStatus = { lastScan: new Date().toISOString(), error: (error as Error).message };
      return;
    }
    if (this.stopped) return;
    this.registry.pruneDiscoveredServices(new Set(listeners.map(listenerKey)));
    this.registry.discoveryStatus = { lastScan: new Date().toISOString(), error: null };
    // Rotate a bounded batch so many listeners cannot starve later worktrees.
    const batch: Listener[] = [];
    for (let i=0; i<Math.min(this.batchSize, listeners.length); i++) batch.push(listeners[(this.cursor+i)%listeners.length]!);
    this.cursor = listeners.length ? (this.cursor+batch.length)%listeners.length : 0;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, batch.length) }, async()=>{
      while (!this.stopped && next < batch.length) {
        const listener = batch[next++]!;
        try {
          const cwd = await this.io.cwd(listener.pid);
          if (!cwd || this.stopped) continue;
          const identity = await this.io.identify(cwd);
          for (const protocol of ['http', 'https']) {
            const url = `${protocol}://${listener.host}:${listener.port}/`;
            const owner = await this.io.verify(listener.pid, url, identity.worktreePath);
            if (!owner || this.stopped) break;
            const status = await this.io.http(url);
            if (status === null) continue;
            // Reject PID reuse, cwd changes, or listener exits during the HTTP request.
            const confirmed = await this.io.verify(listener.pid, url, identity.worktreePath);
            if (confirmed?.startIdentity === owner.startIdentity && confirmed.cwd === owner.cwd && !this.stopped) this.registry.recordDiscovered(identity, confirmed, url, status);
            break;
          }
        } catch { /* Exited processes, inaccessible/non-Git directories, and full worktrees are skipped. */ }
      }
    }));
  }
}
