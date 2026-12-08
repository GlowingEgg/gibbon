import test from 'node:test';
import { worktreeState } from '../dist/lifecycle.js';
import { assertBuild } from '../dist/transport.js';
import { buildInfo } from '../dist/build.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Registry } from '../dist/registry.js';
import { rpcRequest } from '../dist/transport.js';
import { identify } from '../dist/identity.js';
import { targetUrl } from '../dist/protocol.js';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gibbon-registry-'));
  const main = join(dir, 'main'), second = join(dir, 'second'), db = join(dir, 'state/registry.sqlite');
  await mkdir(main);
  git(main, 'init', '-b', 'main');
  git(main, '-c', 'user.name=Gibbon Test', '-c', 'user.email=gibbon@example.invalid', 'commit', '--allow-empty', '-m', 'Fixture');
  git(main, 'worktree', 'add', '-b', 'feature', second);
  let registry = new Registry(db);
  t.after(async () => { registry.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, main, second, get registry() { return registry; }, restart() { registry.close(); registry = new Registry(db); }, async call(method, params, key, actor = 'agent') { const reply = await registry.handle(rpcRequest(method, params, actor, key)); assert.equal(reply.ok, true); return reply.result; } };
}

test('two worktrees share a project but never an environment or service identity', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main, suggestedName: 'Upload fix', registrationKey: 'session-a', harness: 'codex' });
  const b = await f.call('register_environment', { cwd: f.second, suggestedName: 'Dashboard', registrationKey: 'session-b', harness: 'claude' });
  assert.equal(a.environment.projectKey, b.environment.projectKey);
  assert.notEqual(a.environment.id, b.environment.id);
  const sa = await f.call('register_service', { environmentId: a.environment.id, url: 'http://localhost:4317' });
  const sb = await f.call('register_service', { environmentId: b.environment.id, url: 'http://localhost:4318' });
  assert.notEqual(sa.service.id, sb.service.id);
  assert.equal(sa.service.verification, 'unverified');
  await assert.rejects(() => f.call('get_context', { cwd: f.second, bindingId: a.binding.id }), e => e.code === 'AMBIGUOUS_BINDING');
});

test('renames survive restart, preserve aliases across registration, and reach only explicit consumers', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main, suggestedName: 'Old name', registrationKey: 'a' });
  const b = await f.call('register_environment', { cwd: f.main, registrationKey: 'b' });
  const unrelated = await f.call('register_environment', { cwd: f.second, registrationKey: 'other' });
  const changed = await f.call('rename_environment', { environmentId: a.environment.id, name: 'Ready to review', expectedRevision: a.environment.revision }, 'browser-rename', 'browser');
  f.restart();
  const context = await f.call('get_context', { cwd: f.main, bindingId: a.binding.id });
  assert.equal(context.environment.effectiveName, 'Ready to review');
  assert.equal(context.events.find(e => e.id === changed.eventId).deliveryStatus, 'observed');
  assert.equal((await f.call('get_context', { cwd: f.main })).events.length, 0);
  const reregistered = await f.call('register_environment', { cwd: f.main, suggestedName: 'Agent suggestion', bindingId: a.binding.id });
  assert.equal(reregistered.environment.effectiveName, 'Ready to review');
  assert.equal(reregistered.environment.aliasPinned, true);
  await f.call('acknowledge_events', { bindingId: a.binding.id, eventIds: [changed.eventId] });
  assert.ok(!(await f.call('read_events', { bindingId: a.binding.id })).events.some(e => e.id === changed.eventId));
  assert.ok((await f.call('read_events', { bindingId: b.binding.id })).events.some(e => e.id === changed.eventId));
  await assert.rejects(() => f.call('acknowledge_events', { bindingId: unrelated.binding.id, eventIds: [changed.eventId] }), e => e.code === 'PERMISSION_DENIED');
  const following = await f.call('rename_environment', { environmentId: a.environment.id, name: null, expectedRevision: reregistered.environment.revision });
  assert.equal(following.environment.effectiveName, 'Agent suggestion');
});

test('mutation retries are atomic and stale revisions return a conflict', async t => {
  const f = await fixture(t);
  const input = { cwd: f.main, suggestedName: 'Test' };
  const [a,b] = await Promise.all([f.call('register_environment', input, 'same-registration'),f.call('register_environment', input, 'same-registration')]);
  assert.equal(a.binding.id, b.binding.id);
  assert.equal(a.environment.id, b.environment.id);
  await assert.rejects(() => f.call('register_environment', { ...input, suggestedName: 'Different' }, 'same-registration'), e => e.code === 'CONFLICT');
  const params = { environmentId: a.environment.id, name: 'New name', expectedRevision: a.environment.revision };
  const renamed = await f.call('rename_environment', params, 'same-rename');
  f.restart();
  const retried = await f.call('rename_environment', params, 'same-rename');
  assert.equal(renamed.eventId, retried.eventId);
  await assert.rejects(() => f.call('rename_environment', { ...params, name: 'Clobber' }), e => e.code === 'CONFLICT' && e.details.effectiveName === 'New name');
  const events = await f.call('read_events', { bindingId: a.binding.id });
  assert.equal(events.events.filter(e => e.type === 'environment.renamed').length, 1);
});

test('binding handles are never guessed from a cwd and stable keys are scoped to environments', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main });
  const b = await f.call('register_environment', { cwd: f.main });
  assert.notEqual(a.binding.id, b.binding.id);
  const keyed = await f.call('register_environment', { cwd: f.main, registrationKey: 'stable' });
  assert.equal((await f.call('register_environment', { cwd: f.main, registrationKey: 'stable' })).binding.id, keyed.binding.id);
  assert.notEqual((await f.call('register_environment', { cwd: f.second, registrationKey: 'stable' })).binding.id, keyed.binding.id);
});

test('port changes and observed exits create generations without replacing the service', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main });
  const base = { environmentId: a.environment.id, serviceKey: 'web', url: 'http://localhost:4317' };
  const first = (await f.call('register_service', base)).service;
  assert.equal((await f.call('register_service', base)).service.generationId, first.generationId);
  const next = (await f.call('register_service', { ...base, url: 'http://localhost:4318' })).service;
  assert.equal(next.id, first.id); assert.notEqual(next.generationId, first.generationId);
  await assert.rejects(() => f.call('stop_service', { serviceId: next.id, generationId: first.generationId }), e => e.code === 'CONFLICT');
  await f.call('stop_service', { serviceId: next.id, generationId: next.generationId });
  assert.notEqual((await f.call('register_service', { ...base, url: next.url })).service.generationId, next.generationId);
});

test('picker snapshots do not wait for slow probes and never expose an expired ownership lease as verified', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main });
  const { service } = await f.call('register_service', { environmentId: a.environment.id, url: 'http://localhost:4317' });
  const expired = { ...service, health: 'reachable', verification: 'verified', checkedAt: new Date(Date.now()-30_000).toISOString(), leaseExpiresAt: new Date(Date.now()-1000).toISOString() };
  f.registry.db.prepare('UPDATE services SET data=? WHERE id=?').run(JSON.stringify(expired),service.id);
  let release;
  const gate = new Promise(resolve => { release=resolve; });
  t.mock.method(globalThis,'fetch',() => gate);
  let timer;
  try {
    const snapshot = await Promise.race([f.call('list_environments',{}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Snapshot waited for HTTP health')),200);})]);
    assert.equal(snapshot.environments[0].services[0].verification,'unverified');
  } finally {
    clearTimeout(timer);release({status:200,body:{cancel:async()=>{}}});await new Promise(resolve=>setImmediate(resolve));
  }
});

test('changed reported listener PID creates a new generation even when process inspection is unavailable', async t => {
  const f = await fixture(t);
  const a = await f.call('register_environment', { cwd: f.main });
  const params = { environmentId:a.environment.id, url:'http://localhost:4317', primary:true };
  const first = await f.call('register_service', { ...params, ownerPid:2147483645 });
  const again = await f.call('register_service', { ...params, ownerPid:2147483645 });
  assert.equal(first.environment.revision,again.environment.revision);
  assert.equal(first.service.generationId,again.service.generationId);
  const next = await f.call('register_service', { ...params, ownerPid:2147483646 });
  assert.notEqual(next.service.generationId,first.service.generationId);
  assert.equal(next.service.verification,'unverified');
});

test('detached worktrees, separate clones and recreated directories cannot collide', async t => {
  const f = await fixture(t);
  const main = await identify(f.main);
  const detached = join(f.dir, 'detached'); git(f.main, 'worktree', 'add', '--detach', detached);
  assert.equal((await identify(detached)).branch, null);
  const clone = join(f.dir, 'clone'); git(f.main, 'clone', '--quiet', f.main, clone);
  assert.notEqual((await identify(clone)).projectKey, main.projectKey);
  const before = await identify(f.second);
  git(f.main, 'worktree', 'remove', f.second);
  git(f.main, 'worktree', 'add', f.second, 'feature');
  assert.notEqual((await identify(f.second)).identityKey, before.identityKey);
});

test('pending notices paginate, reading preserves them, and handled notices stay handled', async t => {
  const f = await fixture(t);
  let a = await f.call('register_environment', { cwd: f.main });
  for (const name of ['One','Two','Three']) a = { ...a, ...(await f.call('rename_environment', { environmentId: a.environment.id, name, expectedRevision: a.environment.revision })) };
  const first = await f.call('read_events', { bindingId: a.binding.id, limit: 2 });
  assert.equal(first.hasMore, true); assert.equal(first.events.length, 2);
  const second = await f.call('read_events', { bindingId: a.binding.id, after: first.nextCursor });
  assert.ok(second.events.every(e => e.sequence > first.nextCursor));
  const eventId = second.events.at(-1).id;
  await f.call('acknowledge_events', { bindingId: a.binding.id, eventIds: [eventId], outcome: 'handled' });
  await f.call('acknowledge_events', { bindingId: a.binding.id, eventIds: [eventId], outcome: 'observed' });
  assert.ok(!(await f.call('read_events', { bindingId: a.binding.id })).events.some(e => e.id === eventId));
});

test('targets and display data are bounded and never treated as shell text', async t => {
  for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'https://example.com', 'http://user:pass@localhost:3000', 'http://localhost.example.com:3000', 'http://192.168.1.1']) assert.throws(() => targetUrl(value), e => e.code === 'INVALID_TARGET');
  assert.equal(targetUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000/');
  assert.equal(targetUrl('http://[::1]:3000'), 'http://[::1]:3000/');
  const f = await fixture(t);
  const value = '$(touch /tmp/gibbon-should-never-execute) <script>alert(1)</script>';
  assert.equal((await f.call('register_environment', { cwd: f.main, suggestedName: value })).environment.effectiveName, value);
  await assert.rejects(() => f.call('register_environment', { cwd: f.main, suggestedName: 'a'.repeat(161) }));
  await assert.rejects(() => f.registry.handle({ protocolVersion: 9 }), e => e.code === 'PROTOCOL_MISMATCH');
});

test('missing worktrees remove dependent metadata and cached retries cannot restore old identities',async t=>{
  const f=await fixture(t);
  const params={cwd:f.second,registrationKey:'session'};
  const a=await f.call('register_environment',params,'register-again');
  const {service}=await f.call('register_service',{environmentId:a.environment.id,url:'http://localhost:4317'},'service-again');
  const renamed=await f.call('rename_environment',{environmentId:a.environment.id,name:'Pinned',expectedRevision:(await f.call('get_context',{cwd:f.second})).environment.revision},'rename-again');
  await f.call('acknowledge_events',{bindingId:a.binding.id,eventIds:[renamed.eventId]},'ack-again');
  await f.call('stop_service',{serviceId:service.id,generationId:service.generationId},'stop-again');
  const other=await f.call('register_environment',{cwd:f.main},'unrelated');
  git(f.main,'worktree','remove',f.second);
  assert.deepEqual(f.registry.pruneMissing(),[a.environment.id]);
  for (const table of ['services','bindings','events','deliveries']) assert.equal(f.registry.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,table==='bindings'?1:table==='events'?2:table==='deliveries'?2:0);
  assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM requests').get().n,1);
  assert.equal((await f.call('register_environment',{cwd:f.main},'unrelated')).binding.id,other.binding.id);
  git(f.main,'worktree','add',f.second,'feature');
  const next=await f.call('register_environment',params,'register-again');
  assert.notEqual(next.environment.id,a.environment.id);
  assert.notEqual(next.binding.id,a.binding.id);
  assert.equal(next.environment.alias,null);
  assert.equal(next.environment.services.length,0);
});

test('recreated directories are pruned without deleting the replacement and unavailable paths are retained',async t=>{
  const f=await fixture(t);
  const a=await f.call('register_environment',{cwd:f.second});
  assert.equal(worktreeState(a.environment),'present');
  for (const code of ['EACCES','EPERM','EIO']) assert.equal(worktreeState(a.environment,()=>{throw Object.assign(Error(code),{code});}),'unavailable');
  for (const code of ['ENOENT','ENOTDIR']) assert.equal(worktreeState(a.environment,()=>{throw Object.assign(Error(code),{code});}),'missing');
  git(f.main,'worktree','remove',f.second);git(f.main,'worktree','add',f.second,'feature');
  assert.equal(worktreeState(a.environment),'replaced');
  assert.deepEqual(f.registry.pruneMissing(),[a.environment.id]);
  assert.ok((await identify(f.second)).worktreePath);
});

test('a health probe finishing after cleanup cannot resurrect services or events',async t=>{
  const f=await fixture(t);
  const a=await f.call('register_environment',{cwd:f.second});
  await f.call('register_service',{environmentId:a.environment.id,url:'http://localhost:4317'});
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  t.mock.method(globalThis,'fetch',()=>gate);
  await f.call('list_environments',{});
  git(f.main,'worktree','remove',f.second);
  f.registry.pruneMissing();
  release({status:200,body:{cancel:async()=>{}}});
  await new Promise(resolve=>setImmediate(resolve));
  for(const table of ['environments','services','events','deliveries','bindings','requests']) assert.equal(f.registry.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0);
});

test('old builds are diagnosed and mismatched extension requests cannot mutate state',async t=>{
  const f=await fixture(t);
  assert.doesNotThrow(()=>assertBuild(buildInfo));
  assert.throws(()=>assertBuild({version:1,pid:123}),e=>e.code==='BUILD_MISMATCH');
  assert.throws(()=>assertBuild({...buildInfo,buildId:'old'}),e=>e.code==='BUILD_MISMATCH');
  const request=rpcRequest('register_environment',{cwd:f.main});request.clientBuild='old';
  await assert.rejects(()=>f.registry.handle(request),e=>e.code==='BUILD_MISMATCH');
  assert.equal(f.registry.listStored().length,0);
  const ping=rpcRequest('ping',{});ping.clientBuild='old';
  assert.equal((await f.registry.handle(ping)).result.buildId,buildInfo.buildId);
});

test('original schema-1 retry records survive the additive cleanup migration and are pruned by target',async t=>{
  const f=await fixture(t), params={cwd:f.second,registrationKey:'legacy-session'};
  const before=await f.call('register_environment',params,'legacy-register');
  f.registry.db.exec('ALTER TABLE requests DROP COLUMN environment_id');
  f.restart();
  assert.equal((await f.call('register_environment',params,'legacy-register')).binding.id,before.binding.id);
  git(f.main,'worktree','remove',f.second);
  f.registry.pruneMissing();
  assert.equal(f.registry.db.prepare('SELECT COUNT(*) n FROM requests').get().n,0);
});
