import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, stat } from 'node:fs/promises';
import { resolve, basename, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { Fault, targetUrl } from './protocol.js';
import type { Identity, Owner, Service } from './types.js';

const exec = promisify(execFile);
const command = async (cmd: string, args: string[], cwd?: string) => (await exec(cmd, args, { cwd, timeout: 2000, maxBuffer: 256 * 1024 })).stdout.trim();
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export async function identify(cwd: string): Promise<Identity> {
  try {
    const at = await realpath(cwd);
    const git = (...args: string[]) => command('git', ['-C', at, 'rev-parse', ...args]);
    const worktreePath = await realpath(await git('--show-toplevel'));
    const gitDir = await realpath(resolve(at, await git('--absolute-git-dir')));
    const projectKey = await realpath(resolve(at, await git('--git-common-dir')));
    const [dir, wt] = await Promise.all([stat(gitDir), stat(worktreePath)]);
    const branch = await git('--abbrev-ref', 'HEAD').catch(() => 'HEAD');
    const headSha = await git('--verify', 'HEAD').catch(() => 'unborn');
    return { identityKey: hash([projectKey, gitDir, dir.dev, dir.ino, dir.birthtimeMs, worktreePath, wt.ino, wt.birthtimeMs].join('|')), projectKey, projectName: basename(resolve(projectKey, '..')), worktreePath, branch: branch === 'HEAD' ? null : branch, headSha, gitDir };
  } catch { throw new Fault('INVALID_WORKTREE', `No accessible Git worktree at ${cwd}. Initialize Git or select a worktree first.`); }
}

export async function processIdentity(pid: number): Promise<string | null> {
  try { return await command('ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'comm=']); } catch { return null; }
}
export async function processCommand(pid: number): Promise<string | null> {
  try { return await command('ps', ['-p', String(pid), '-o', 'command=']); } catch { return null; }
}
export async function processGroup(pid: number): Promise<number | null> {
  try { const value=Number(await command('ps',['-p',String(pid),'-o','pgid='])); return value>0?value:null; } catch { return null; }
}
export async function verifiedOwner(pid: number, url: string, worktreePath: string): Promise<Owner | null> {
  try {
    const startIdentity = await processIdentity(pid);
    if (!startIdentity) return null;
    const port = new URL(url).port || (url.startsWith('https:') ? '443' : '80');
    const [listener, cwdOutput] = await Promise.all([
      command('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn']),
      command('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fn']),
    ]);
    const path = cwdOutput.split('\n').find(l => l.startsWith('n'))?.slice(1);
    if (!listener.includes(`p${pid}\n`) || !path) return null;
    const cwd = await realpath(path);
    if (cwd !== worktreePath && !cwd.startsWith(worktreePath + sep)) return null;
    if ((await identify(cwd)).worktreePath !== worktreePath) return null;
    const groupId = await processGroup(pid);
    if (await processIdentity(pid) !== startIdentity) return null;
    return { pid, startIdentity, cwd, ...(groupId ? { groupId } : {}) };
  } catch { return null; }
}

export async function probe(service: Service, worktreePath: string): Promise<Service> {
  if (service.health === 'stopped') return service;
  let verification: Service['verification'] = 'unverified';
  if (service.owner) {
    const owner = await verifiedOwner(service.owner.pid, service.url, worktreePath);
    verification = owner?.startIdentity === service.owner.startIdentity ? 'verified' : 'stale';
  }
  let health: Service['health'] = 'unreachable';
  let httpStatus = null;
  try {
    // No redirect following: this only establishes HTTP reachability, never app readiness.
    const response = await fetch(targetUrl(service.url), { redirect: 'manual', signal: AbortSignal.timeout(2000) });
    httpStatus = response.status;
    await response.body?.cancel();
    health = 'reachable';
  } catch { /* An HTTP failure is not proof that the process exited. */ }
  return { ...service, verification, health, httpStatus, checkedAt: new Date().toISOString(), leaseExpiresAt: new Date(Date.now() + 15_000).toISOString() };
}
