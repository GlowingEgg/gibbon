import { parseArgs } from 'node:util';
import { readFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { call, ensureDaemon, restartDaemon, serve, exchange, rpcRequest } from './transport.js';
import { nativeHost, extensionId } from './native.js';
import { mcpServer } from './mcp.js';
import { installation } from './install.js';
import { root, stateDir, socketPath, nativeManifestDir } from './paths.js';
import { HOST_NAME, Fault } from './protocol.js';
import { buildInfo } from './build.js';
import { resolveExecutable } from './service-actions.js';

const help = `Gibbon — named worktree previews in your Chrome browser

  gibbon register --name "Fix uploads" --url http://localhost:4317
                  [--cwd PATH] [--harness codex|claude] [--owner-pid PID]
                  [--binding ID | --registration-key KEY] [--key web]
                  [--launch '["npm","run","dev","--","--port","4317"]']
                  [--launch-cwd PATH]
  gibbon context [--cwd PATH] [--binding ID]
  gibbon list
  gibbon service register --environment ID --url URL [--key web] [--owner-pid PID]
  gibbon service stop --service ID --generation ID
  gibbon service start --service ID --generation ID --launch-id ID
  gibbon remove ENVIRONMENT [--dry-run]  Stop servers; remove entry; keep worktree files
  gibbon rename ENVIRONMENT "New name" --expected-revision N
  gibbon follow ENVIRONMENT --expected-revision N
  gibbon events list --binding ID
  gibbon events ack --binding ID --event ID [--event ID] [--outcome handled|observed]
  gibbon install [--dry-run]             Install Chrome bridge and both agent skills
  gibbon uninstall [--dry-run]           Preserve app data and unrelated settings
  gibbon doctor                         Diagnose the local setup
  gibbon refresh                        Refresh installed bridge/skills and restart helper
  gibbon daemon start | restart | serve Start, safely restart, or run in foreground
  gibbon mcp                            MCP stdio server

Add --json for machine-readable output. Use GIBBON_HOME to isolate registry data.
Display renames wait in the agent inbox; this release does not rename conversations.
`;
async function main() {
  const args = process.argv.slice(2);
  // Chrome appends its origin and sometimes a parent-window argument.
  if (args[0] === 'native-host') return nativeHost(args[1]);
  if (args[0] === 'mcp') return mcpServer();
  const { values: f, positionals: p } = parseArgs({ args, allowPositionals: true, options: {
    json: { type: 'boolean' }, help: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    cwd: { type: 'string' }, name: { type: 'string' }, url: { type: 'string' }, key: { type: 'string' },
    binding: { type: 'string' }, 'registration-key': { type: 'string' }, harness: { type: 'string' },
    environment: { type: 'string' }, 'owner-pid': { type: 'string' }, primary: { type: 'boolean' },
    'expected-revision': { type: 'string' }, event: { type: 'string', multiple: true }, outcome: { type: 'string' },
    service: { type: 'string' }, generation: { type: 'string' }, after: { type: 'string' },
    limit: { type: 'string' }, offset: { type: 'string' }, search: { type: 'string' }, home: { type: 'string' },
    'idempotency-key': { type: 'string' },
    launch: {type:'string'}, 'launch-cwd': {type:'string'}, 'clear-launch': {type:'boolean'}, 'launch-id': {type:'string'},
  } });
  if (f.help || !p[0]) { process.stdout.write(help); return; }
  const command = p[0], sub = p[1];
  const cwd = resolve(f.cwd ?? process.cwd());
  const options = { key: f['idempotency-key'] };
  let launch;
  if (f.launch && f['clear-launch']) throw new Fault('INVALID_REQUEST','Use --launch or --clear-launch, not both.');
  if (f['clear-launch']) launch=null;
  if (f.launch) {
    const argv:unknown=JSON.parse(f.launch);
    if (!Array.isArray(argv) || !argv.length || argv.some(v=>typeof v!=='string')) throw new Fault('INVALID_LAUNCH','--launch must be a JSON array containing the executable and its arguments.');
    const launchCwd=resolve(f['launch-cwd']??cwd);
    launch={executable:await resolveExecutable(argv[0] as string,launchCwd),args:argv.slice(1) as string[],cwd:launchCwd};
  }
  if (command==='register' && launch!==undefined && !f.url) throw new Fault('INVALID_REQUEST','A start recipe needs the service URL. Include --url.');
  const need = (value: string | undefined, what: string) => { if (!value) throw new Fault('INVALID_REQUEST', `Missing ${what}. See gibbon --help.`); return value; };
  let result: any;
  if (command === 'install' || command === 'uninstall') result = await installation({ home: f.home, dryRun: f['dry-run'], uninstall: command === 'uninstall' });
  else if (command === 'refresh') {
    const installed = await installation({ home: f.home, dryRun: f['dry-run'] });
    result = f['dry-run'] ? installed : { installation: installed, helper: await restartDaemon(), nextStep: 'Click Reload on Gibbon at chrome://extensions. Restart agent sessions to pick up updated skills.' };
  }
  else if (command === 'daemon' && sub === 'serve') { await serve(); return; }
  else if (command === 'daemon' && sub === 'start') { await ensureDaemon(); result = { running: true, socket: socketPath() }; }
  else if (command === 'daemon' && sub === 'restart') result = await restartDaemon();
  else if (command === 'context') result = await call('get_context', { cwd, bindingId: f.binding });
  else if (command === 'register') {
    result = await call('register_environment', { cwd, suggestedName: f.name, bindingId: f.binding, registrationKey: f['registration-key'], harness: (f.harness ?? 'other') as 'codex' }, options);
    if (f.url) {
      const service = await call('register_service', { environmentId: result.environment.id, url: f.url, serviceKey: f.key ?? 'web', displayName: f.key ? f.key[0]!.toUpperCase() + f.key.slice(1) : 'Web', ownerPid: f['owner-pid'] ? Number(f['owner-pid']) : undefined, primary: f.primary, launch }, { key: options.key ? `${options.key}:service` : undefined });
      result = { ...result, ...(service as object) };
    }
  } else if (command === 'service' && sub === 'register') result = await call('register_service', { environmentId: need(f.environment, '--environment'), url: need(f.url, '--url'), serviceKey: f.key, displayName: f.name, ownerPid: f['owner-pid'] ? Number(f['owner-pid']) : undefined, primary: f.primary, launch }, options);
  else if (command === 'service' && sub === 'start') result = await call('start_service',{serviceId:need(f.service,'--service'),generationId:need(f.generation,'--generation'),launchId:need(f['launch-id'],'--launch-id')},options);
  else if (command==='remove') {
    const id=need(sub,'environment ID');let offset=0, env;
    do {const page=await call('list_environments',{offset,limit:100}) as {environments:any[];hasMore:boolean;nextOffset:number};env=page.environments.find(e=>e.id===id);if(env || !page.hasMore)break;offset=page.nextOffset;} while(offset<10000);
    if(!env)throw new Fault('NOT_FOUND','This worktree entry is no longer registered.');
    result=f['dry-run']?{action:'Stop verified servers and remove Gibbon entry',environment:env,worktreeFilesPreserved:true}:await call('remove_environment',{environmentId:id,expectedRevision:env.revision,services:env.services.map((s:any)=>({id:s.id,generationId:s.generationId}))},options);
  }
  else if (command === 'service' && sub === 'stop') result = await call('stop_service', { serviceId: need(f.service, '--service'), generationId: need(f.generation, '--generation') }, options);
  else if (command === 'list') result = await call('list_environments', { search: f.search, offset: f.offset ? Number(f.offset) : undefined, limit: f.limit ? Number(f.limit) : undefined });
  else if (command === 'rename' || command === 'follow') result = await call('rename_environment', { environmentId: need(sub, 'environment ID'), name: command === 'follow' ? null : need(p[2], 'name'), expectedRevision: Number(need(f['expected-revision'], '--expected-revision')) }, options);
  else if (command === 'events' && sub === 'list') result = await call('read_events', { bindingId: need(f.binding, '--binding'), after: f.after ? Number(f.after) : undefined, limit: f.limit ? Number(f.limit) : undefined });
  else if (command === 'events' && sub === 'ack') result = await call('acknowledge_events', { bindingId: need(f.binding, '--binding'), eventIds: f.event ?? [], outcome: (f.outcome ?? 'handled') as 'handled' }, options);
  else if (command === 'doctor') {
    try { result = { ...(await call('doctor', {}, { autoStart: false }) as object), helperAvailable: true }; }
    catch (error) { result = { helperAvailable: false, helperError: (error as Error).message, node: process.version, platform: process.platform }; }
    let manifest: any = null;
    try { manifest = JSON.parse(await readFile(join(nativeManifestDir(), `${HOST_NAME}.json`), 'utf8')); } catch { /* Missing registration is an actionable diagnostic. */ }
    let executableAvailable = false;
    try { if (manifest?.path) { await access(manifest.path, 1); executableAvailable = true; } } catch { /* Report below. */ }
    let runningHelper: unknown = null;
    try { const ping = await exchange(rpcRequest('ping',{}),500); if (ping.ok) runningHelper = ping.result; } catch { /* Report unavailable above. */ }
    result = { ...result, expectedBuild: buildInfo, runningHelper, stateDirectory: stateDir(), socket: socketPath(), extensionId: extensionId(), extensionDirectory: join(root, 'dist/extension'), nativeHostInstalled: !!manifest, nativeHostExecutable: executableAvailable, originMatches: manifest?.allowed_origins?.includes(`chrome-extension://${extensionId()}/`) ?? false, nextStep: !manifest ? 'Run ./bin/gibbon install, then load dist/extension unpacked at chrome://extensions.' : 'Run npm run refresh from the Gibbon checkout, then click Reload on Gibbon at chrome://extensions.' };
    if (!result.helperAvailable || !result.nativeHostInstalled || !result.nativeHostExecutable || !result.originMatches) process.exitCode = 1;
  } else if (command === 'open') throw new Fault('NO_BROWSER', 'Open previews using the Gibbon Chrome picker. Agent-triggered browser focus is not supported in this release.');
  else throw new Fault('INVALID_REQUEST', 'Unknown command. See gibbon --help.');
  if (f.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (result.environments) {
    process.stdout.write(result.environments.length ? result.environments.map((e: any) => `${e.effectiveName}\n  ${e.projectName} · ${e.branch ?? 'detached'}\n  ${e.services.map((s: any) => `${s.url} (${s.verification}, ${s.health})`).join('\n  ') || 'No preview registered'}\n  ${e.id}`).join('\n\n') + '\n' : 'No previews yet. Register one with gibbon register --name "Your task" --url http://localhost:PORT\n');
  } else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
main().catch(error => {
  const result = { error: { code: error instanceof Fault ? error.code : 'INTERNAL_ERROR', message: error.message, ...(error instanceof Fault && error.details !== undefined ? { details: error.details } : {}) } };
  const stream = process.argv.includes('--json') ? process.stdout : process.stderr;
  stream.write(JSON.stringify(result, null, 2) + '\n'); process.exitCode = 1;
});
