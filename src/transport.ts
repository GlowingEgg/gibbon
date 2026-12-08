import { createConnection, createServer, type Server } from 'node:net';
import { mkdir, chmod, lstat, unlink, open, readFile, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Registry } from './registry.js';
import { socketPath, stateDir } from './paths.js';
import { uid, Fault, VERSION, MAX_BYTES, failure, mutations, type Method, type Params, type Reply, type Request } from './protocol.js';
import { buildInfo } from './build.js';
import { processIdentity, processCommand } from './identity.js';
import { Discovery } from './discovery.js';

export function rpcRequest<M extends Method>(method: M, params: Params<M>, actor: Request['actor'] = 'cli', key?: string): Request {
  return { protocolVersion: VERSION, clientBuild: buildInfo.buildId, requestId: uid('req'), method, params, actor, ...(mutations.has(method) ? { idempotencyKey: key ?? uid('op') } : {}) };
}
export function exchange(request: Request, timeout = 12_000): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath());
    let bytes = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(new Fault('DAEMON_UNAVAILABLE', 'The local helper timed out. Run gibbon doctor.')), timeout);
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > MAX_BYTES) return socket.destroy(new Fault('TOO_LARGE', 'The helper response exceeded the message limit.'));
      const end = bytes.indexOf(10);
      if (end >= 0) {
        try {
          const reply = JSON.parse(bytes.subarray(0, end).toString()) as Reply;
          if (reply.requestId !== request.requestId || reply.protocolVersion !== VERSION || typeof reply.ok !== 'boolean') throw new Fault('PROTOCOL_MISMATCH', 'Unexpected helper response.');
          resolve(reply);
        } catch (e) { reject(e); }
        socket.end();
      }
    });
    socket.on('error', reject);
    socket.on('close', () => { clearTimeout(timer); reject(new Fault('DAEMON_UNAVAILABLE', 'The local helper disconnected.')); });
  });
}
export function assertBuild(info: { buildId?: string; appVersion?: string }) {
  if (info.buildId !== buildInfo.buildId || info.appVersion !== buildInfo.appVersion) throw new Fault('BUILD_MISMATCH', 'The running Gibbon helper is from a different build. Run npm run refresh in the Gibbon checkout, then reload Gibbon at chrome://extensions.', { expected: buildInfo, running: info });
}
export async function ensureDaemon(): Promise<void> {
  let running: Reply | undefined;
  try { running = await exchange(rpcRequest('ping', {}), 500); } catch { /* Try starting the independent helper. */ }
  if (running?.ok) { assertBuild(running.result as typeof buildInfo); return; }
  await mkdir(stateDir(), { recursive: true, mode: 0o700 });
  const log = await open(join(stateDir(), 'daemon.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./cli.js', import.meta.url)), 'daemon', 'serve'], { detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env });
    child.on('error', () => {});
    child.unref();
  } finally { await log.close(); }
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 100));
    let reply: Reply | undefined;
    try { reply = await exchange(rpcRequest('ping', {}), 500); } catch { /* Startup is bounded to three seconds. */ }
    if (reply?.ok) { assertBuild(reply.result as typeof buildInfo); return; }
  }
  throw new Fault('DAEMON_UNAVAILABLE', `Cannot reach the local helper. Run gibbon daemon serve. Log: ${join(stateDir(), 'daemon.log')}`);
}
export async function restartDaemon() {
  let reply: Reply | undefined;
  try { reply = await exchange(rpcRequest('ping', {}), 1000); } catch { /* No reachable helper: use normal startup/lock handling. */ }
  if (reply?.ok) {
    const pid = (reply.result as { pid: number }).pid;
    const lockPid = Number(await readFile(join(dirname(socketPath()), 'lock/pid'), 'utf8'));
    const identity = Number.isSafeInteger(pid) && pid > 0 ? await processIdentity(pid) : null;
    // Support the pre-versioning helper too. Trust only the process serving our
    // private socket AND holding its singleton lock, with a Gibbon daemon command.
    const command = identity ? await processCommand(pid) : null;
    if (pid !== lockPid || pid === process.pid || !identity || !command || !/[/\\]cli\.js\s+daemon\s+serve(?:\s|$)/.test(command)) throw new Fault('PERMISSION_DENIED', 'Cannot verify the Gibbon helper process. No process was stopped.');
    const confirmed = await exchange(rpcRequest('ping', {}), 1000);
    if (!confirmed.ok || (confirmed.result as { pid: number }).pid !== pid || await processIdentity(pid) !== identity) throw new Fault('CONFLICT', 'The Gibbon helper changed during restart. Try again.');
    process.kill(pid, 'SIGTERM');
    for (let i=0; i<50; i++) {
      if (await processIdentity(pid) !== identity) break;
      await new Promise(r=>setTimeout(r,100));
      if (i===49) throw new Fault('DAEMON_UNAVAILABLE', 'The helper did not stop within five seconds. Preview processes were left running.');
    }
  }
  await ensureDaemon();
  return { running: true, ...buildInfo, socket: socketPath() };
}
export async function call<M extends Method>(method: M, params: Params<M>, options: { actor?: Request['actor']; key?: string; autoStart?: boolean } = {}): Promise<unknown> {
  if (options.autoStart !== false) await ensureDaemon();
  else if (method !== 'ping') {
    const ping = await exchange(rpcRequest('ping',{}));
    if (!ping.ok) throw new Fault(ping.error.code,ping.error.message,ping.error.details);
    assertBuild(ping.result as typeof buildInfo);
  }
  const reply = await exchange(rpcRequest(method, params, options.actor, options.key));
  if (!reply.ok) throw new Fault(reply.error.code, reply.error.message, reply.error.details);
  return reply.result;
}

export async function serve(): Promise<Server | null> {
  const path = socketPath();
  const runtime = dirname(path);
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const info = await lstat(runtime);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && info.uid !== process.getuid())) throw new Fault('PERMISSION_DENIED', 'The runtime directory must be owned by this user.');
  await chmod(runtime, 0o700);
  // mkdir is the cross-process singleton lock. Only a live PID keeps a crash lock.
  const lock = join(runtime, 'lock');
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    try { const reply = await exchange(rpcRequest('ping', {}), 500); if (reply.ok) return null; } catch { /* Check whether the lock holder exited. */ }
    let pid = NaN;
    try { pid = Number(await readFile(join(lock, 'pid'), 'utf8')); } catch { /* A concurrent starter has not published its PID yet. */ }
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); return null; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return null; }
    await unlink(join(lock, 'pid')); await rmdir(lock);
    return serve();
  }
  const pidFile = await open(join(lock, 'pid'), 'wx', 0o600);
  await pidFile.writeFile(String(process.pid)); await pidFile.close();
  let registry: Registry;
  const cleanupFiles = async () => { await unlink(path).catch(() => {}); await unlink(join(lock, 'pid')).catch(() => {}); await rmdir(lock).catch(() => {}); };
  try {
    await unlink(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
    registry = new Registry(join(stateDir(), 'registry.sqlite'));
  } catch (e) { await cleanupFiles(); throw e; }
  const server = createServer(socket => {
    let bytes = Buffer.alloc(0);
    let received = false;
    socket.setTimeout(15_000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', async chunk => {
      if (received) return;
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > MAX_BYTES) { received = true; socket.end(JSON.stringify(failure(new Fault('TOO_LARGE', 'Request exceeds 512 KiB.'))) + '\n'); return; }
      const end = bytes.indexOf(10);
      if (end < 0) return;
      received = true;
      let requestId: string | undefined;
      let reply: Reply;
      try {
        const raw = JSON.parse(bytes.subarray(0, end).toString()); requestId = raw?.requestId;
        reply = await registry.handle(raw);
      } catch (e) { if (!(e instanceof Fault)) console.error(e); reply = failure(e, requestId); }
      let output = JSON.stringify(reply);
      if (Buffer.byteLength(output) > MAX_BYTES - 1) output = JSON.stringify(failure(new Fault('TOO_LARGE', 'Use a smaller page size.'), requestId));
      socket.end(output + '\n');
    });
  });
  try { await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); }); await chmod(path, 0o600); }
  catch (e) { registry.close(); await cleanupFiles(); throw e; }
  let closing = false;
  const discovery = new Discovery(registry);
  const maintain = () => { void discovery.scan().catch(error=>console.error('Maintenance:', error)); };
  const maintenance = setInterval(maintain, 5000);
  maintenance.unref();
  maintain();
  const stop = () => {
    if (closing) return; closing = true;
    clearInterval(maintenance); discovery.stop();
    server.close(() => { registry.close(); void cleanupFiles().then(() => process.exit(0)); });
  };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  return server;
}
