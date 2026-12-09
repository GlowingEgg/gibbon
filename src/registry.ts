import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { envelope, methods, mutations, pickerMethods, uid, Fault, VERSION, targetUrl, targetPort, type Reply, type Method, type Request } from './protocol.js';
import { identify, verifiedOwner, probe } from './identity.js';
import { effectiveName, capabilities, type Environment, type Binding, type Service, type Notice, type Identity, type Owner, type LaunchSpec } from './types.js';
import { ProcessActions, validateLaunch, type ServiceActions } from './service-actions.js';

import { worktreeState } from './lifecycle.js';
import { buildInfo } from './build.js';

type Row = { data: string };
const parse = <T>(r: unknown): T => JSON.parse((r as Row).data) as T;
const now = () => new Date().toISOString();

export class Registry {
  readonly db: DatabaseSync;
  private refreshing = new Map<string, Promise<void>>();
  private closed = false;
  private actionJobs = new Set<Promise<void>>();
  private readonly logDirectory: string;
  discoveryStatus: { lastScan: string | null; error: string | null } = { lastScan: null, error: null };
  constructor(path: string, private actions: ServiceActions = new ProcessActions()) {
    this.logDirectory=join(dirname(path),'logs');
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS meta(version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS environments(id TEXT PRIMARY KEY, identity_key TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY, environment_id TEXT NOT NULL, registration_key TEXT, data TEXT NOT NULL, UNIQUE(environment_id, registration_key));
      CREATE TABLE IF NOT EXISTS services(id TEXT PRIMARY KEY, environment_id TEXT NOT NULL, service_key TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(environment_id, service_key));
      CREATE TABLE IF NOT EXISTS events(sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, environment_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries(event_id TEXT NOT NULL, binding_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', PRIMARY KEY(event_id, binding_id));
      CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ignored_environments(identity_key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS binding_environment ON bindings(environment_id);
      CREATE INDEX IF NOT EXISTS delivery_binding ON deliveries(binding_id, status);
    `);
    const meta = this.db.prepare('SELECT version FROM meta').get() as { version: number } | undefined;
    if (meta && meta.version !== 1) throw new Fault('STORAGE_MISMATCH', 'Unsupported database version. Back up the database before upgrading.');
    if (!(this.db.prepare('PRAGMA table_info(requests)').all() as { name: string }[]).some(c => c.name === 'environment_id')) this.db.exec('ALTER TABLE requests ADD COLUMN environment_id TEXT');
    if (!meta) this.db.prepare('INSERT INTO meta VALUES (1)').run();
    // A prior lease cannot establish that the same process still owns this listener.
    for (const service of this.services()) this.saveService({ ...service, verification: 'unverified', checkedAt: null, leaseExpiresAt: null, ...(service.startup?.status==='starting'?{startup:{...service.startup,status:'failed',error:'The helper restarted during startup. Check the server or retry.'}}:{}) });
    for (const env of this.listStored()) if (env.removal?.status==='stopping') this.saveEnvironment({...env,revision:env.revision+1,removal:{...env.removal,status:'failed',error:'The helper restarted during removal. Retry to finish stopping and removing this entry.'}});
  }
  close() { this.closed = true; this.db.close(); }
  async settleActions() { await Promise.all([...this.actionJobs]); }
  private assertIdle(env: Environment) { if (env.removal?.status==='stopping') throw new Fault('BUSY','This worktree entry is being stopped and removed.'); }
  private queue(job: Promise<void>) { const tracked=job.catch(error=>console.error('Lifecycle operation:',error)).finally(()=>this.actionJobs.delete(tracked));this.actionJobs.add(tracked); }
  private async startJob(service: Service, env: Environment) {
    const token=service.startup!.token;
    const current=()=>{
      if (this.closed) throw new Fault('HELPER_CLOSED','The helper is closing.');
      const row=this.db.prepare('SELECT data FROM services WHERE id=?').get(service.id);
      if (!row || parse<Service>(row).startup?.token!==token) throw new Fault('OPERATION_CANCELLED','The start request is no longer current.');
    };
    try {
      const result=await this.actions.start(service,env,service.startup!.logPath,run=>{current();this.saveService({...this.getService(service.id),managedRun:run});},current);
      current();
      const latest=this.getService(service.id);
      this.saveService({...latest,owner:result.owner,reportedOwnerPid:result.owner.pid,managedRun:result.run,startup:null,verification:'verified',health:'reachable',httpStatus:result.httpStatus,checkedAt:now(),leaseExpiresAt:new Date(Date.now()+15_000).toISOString(),revision:latest.revision+1});
      this.event(env.id,'service.started',{serviceId:service.id,generationId:latest.generationId},'daemon');
    } catch(error) {
      if (this.closed) return;
      const row=this.db.prepare('SELECT data FROM services WHERE id=?').get(service.id);
      if (!row) return;
      const latest=parse<Service>(row);
      if (latest.startup?.token===token) this.saveService({...latest,startup:{...latest.startup,status:'failed',error:(error as Error).message.slice(0,500)},health:'unreachable',revision:latest.revision+1});
    }
  }
  private async removeJob(env: Environment, services: Service[], req: Request, fingerprint: string) {
    try {
      await this.actions.stop(services,env);
      if (this.closed) return;
      const latest=this.getEnvironment(env.id);
      if (latest.removal?.token!==env.removal?.token) return;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare('INSERT OR REPLACE INTO ignored_environments VALUES(?,?)').run(env.identityKey,JSON.stringify({worktreePath:env.worktreePath,removedAt:now()}));
        this.removeEnvironment(env.id);
        this.db.prepare('INSERT INTO requests(key,fingerprint,data,environment_id) VALUES(?,?,?,NULL)').run(req.idempotencyKey!,fingerprint,JSON.stringify({removed:true,environmentId:env.id}));
        this.db.exec('COMMIT');
      } catch(error) {this.db.exec('ROLLBACK');throw error;}
    } catch(error) {
      if (this.closed) return;
      const row=this.db.prepare('SELECT data FROM environments WHERE id=?').get(env.id);
      if (!row) return;
      const latest=parse<Environment>(row);
      if (latest.removal?.token===env.removal?.token) this.saveEnvironment({...latest,revision:latest.revision+1,removal:{...latest.removal!,status:'failed',error:(error as Error).message.slice(0,500)}});
    }
  }
  listStored(): Environment[] {
    return this.db.prepare('SELECT data FROM environments ORDER BY rowid DESC').all().map(r=>parse<Environment>(r));
  }
  storedServices(environmentId: string): Service[] { return this.services(environmentId); }
  private invalidateService(id: string) {
    this.db.prepare(`DELETE FROM requests WHERE json_extract(data,'$.service.id')=?
      OR EXISTS (SELECT 1 FROM json_tree(requests.data,'$.environment.services') s WHERE s.key='id' AND s.value=?)`).run(id,id);
  }
  private removeEnvironment(id: string) {
    this.db.prepare(`DELETE FROM requests WHERE environment_id=? OR json_extract(data,'$.environment.id')=? OR json_extract(data,'$.service.environmentId')=?
      OR (environment_id IS NULL AND json_extract(data,'$.stopped')=1)
      OR EXISTS (SELECT 1 FROM json_each(requests.data,'$.acknowledged') a JOIN events e ON e.id=a.value WHERE e.environment_id=?)`).run(id,id,id,id);
    this.db.prepare('DELETE FROM deliveries WHERE event_id IN (SELECT id FROM events WHERE environment_id=?) OR binding_id IN (SELECT id FROM bindings WHERE environment_id=?)').run(id,id);
    for (const table of ['events','bindings','services']) this.db.prepare(`DELETE FROM ${table} WHERE environment_id=?`).run(id);
    this.db.prepare('DELETE FROM environments WHERE id=?').run(id);
  }
  pruneMissing(): string[] {
    const removed = this.listStored().filter(e=>['missing','replaced'].includes(worktreeState(e))).map(e=>e.id);
    if (!removed.length) return [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of removed) {
        this.removeEnvironment(id);
      }
      this.db.exec('COMMIT'); return removed;
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private removeDiscoveredService(s: Service) {
    if (this.getEnvironment(s.environmentId).removal?.status==='stopping') return;
    this.db.prepare('DELETE FROM services WHERE id=?').run(s.id);
    this.invalidateService(s.id);
    const env = this.getEnvironment(s.environmentId);
    if (env.primaryServiceId===s.id) { env.primaryServiceId=this.services(env.id)[0]?.id??null;env.revision++;this.saveEnvironment(env); }
    if (env.discovered && !this.services(env.id).length && !this.db.prepare('SELECT 1 FROM bindings WHERE environment_id=?').get(env.id)) this.removeEnvironment(env.id);
  }
  pruneDiscoveredServices(active: Set<string>) {
    const removed = this.services().filter(s=>s.discovered && !active.has(`${s.reportedOwnerPid}:${targetPort(s.url)}`));
    if (!removed.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const s of removed) this.removeDiscoveredService(s);
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK');throw error; }
  }
  recordDiscovered(identity: Identity, owner: Owner, url: string, httpStatus: number) {
    // Called only after listener ownership and HTTP checks. No fabricated agent binding,
    // and periodic discovery must not accumulate idempotency-cache entries.
    if (this.closed || worktreeState(identity) !== 'present' || this.db.prepare('SELECT 1 FROM ignored_environments WHERE identity_key=?').get(identity.identityKey)) return;
    this.pruneMissing();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const req: Request = { protocolVersion: VERSION, requestId: uid('scan'), method: 'register_environment', params: {}, actor: 'cli' };
      const { environment } = this.mutate(req, { bindAgent: false }, identity) as { environment: Environment };
      const existing = this.services(environment.id);
      if (environment.removal?.status==='stopping') {this.db.exec('COMMIT');return;}
      const port = targetPort(url);
      for (const stale of this.services().filter(s=>s.discovered && s.reportedOwnerPid===owner.pid && targetPort(s.url)===port && s.environmentId!==environment.id)) this.removeDiscoveredService(stale);
      // A human/agent registration owns its service name and generation. Avoid duplicates
      // even when it used localhost instead of the discovered numeric loopback address.
      if (existing.some(s => !s.discovered && targetPort(s.url) === port)) { this.db.exec('COMMIT'); return; }
      const old = existing.find(s => s.discovered && targetPort(s.url) === port);
      const { service } = this.mutate({ ...req, method: 'register_service' }, { environmentId: environment.id, serviceKey: old?.serviceKey ?? `auto-${port}`, displayName: old?.displayName ?? `Server :${port}`, url, ownerPid: owner.pid, discovered: true }, undefined, owner) as { service: Service };
      this.saveService({ ...service, health: 'reachable', verification: 'verified', httpStatus, checkedAt: now(), leaseExpiresAt: new Date(Date.now()+15_000).toISOString() });
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private getEnvironment(id: string): Environment {
    const row = this.db.prepare('SELECT data FROM environments WHERE id=?').get(id);
    if (!row) throw new Fault('NOT_FOUND', `Unknown environment ${id}`);
    return parse(row);
  }
  private getBinding(id: string): Binding {
    const row = this.db.prepare('SELECT data FROM bindings WHERE id=?').get(id);
    if (!row) throw new Fault('NOT_FOUND', `Unknown binding ${id}. Register this agent first.`);
    return parse(row);
  }
  private getService(id: string): Service {
    const row = this.db.prepare('SELECT data FROM services WHERE id=?').get(id);
    if (!row) throw new Fault('NOT_FOUND', `Unknown service ${id}`);
    return parse(row);
  }
  private services(environmentId?: string): Service[] {
    return (environmentId ? this.db.prepare('SELECT data FROM services WHERE environment_id=?').all(environmentId) : this.db.prepare('SELECT data FROM services').all()).map(r => parse<Service>(r));
  }
  private saveEnvironment(e: Environment) {
    this.db.prepare('INSERT INTO environments VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(e.id, e.identityKey, JSON.stringify(e));
  }
  private saveService(s: Service) {
    this.db.prepare('INSERT INTO services VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(s.id, s.environmentId, s.serviceKey, JSON.stringify(s));
  }
  private event(environmentId: string, type: string, payload: unknown, actor: string) {
    const event = { id: uid('evt'), environmentId, type, actor, timestamp: now(), payload };
    const result = this.db.prepare('INSERT INTO events(id,environment_id,type,data) VALUES(?,?,?,?)').run(event.id, environmentId, type, JSON.stringify(event));
    this.db.prepare('INSERT INTO deliveries(event_id,binding_id) SELECT ?,id FROM bindings WHERE environment_id=?').run(event.id, environmentId);
    return { ...event, sequence: Number(result.lastInsertRowid) };
  }
  private view(e: Environment) {
    const bindings = this.db.prepare('SELECT data FROM bindings WHERE environment_id=?').all(e.id).map(r => parse<Binding>(r));
    const pending = this.db.prepare(`SELECT COUNT(*) AS n FROM deliveries d JOIN events e ON e.id=d.event_id WHERE e.environment_id=? AND e.type='environment.renamed' AND d.status!='handled'`).get(e.id) as { n: number };
    const services = this.services(e.id).map(s => s.verification === 'verified' && (!s.leaseExpiresAt || Date.parse(s.leaseExpiresAt) <= Date.now()) ? { ...s, verification: 'unverified' as const } : s);
    return { ...e, effectiveName: effectiveName(e), aliasPinned: e.alias !== null, missingWorktree: !existsSync(e.worktreePath), services, bindings, pendingAgentUpdates: pending.n, capabilities };
  }
  private inbox(bindingId: string, after = 0, limit = 50) {
    this.getBinding(bindingId);
    const rows = this.db.prepare(`SELECT e.data,e.sequence,d.status FROM events e JOIN deliveries d ON e.id=d.event_id WHERE d.binding_id=? AND d.status!='handled' AND e.sequence>? ORDER BY e.sequence LIMIT ?`).all(bindingId, after, limit + 1) as { data: string; sequence: number; status: string }[];
    const hasMore = rows.length > limit;
    const notices = rows.slice(0, limit).map(r => ({ ...parse<Notice>(r), sequence: r.sequence, deliveryStatus: r.status === 'queued' ? 'observed' : r.status }));
    for (const e of notices) this.db.prepare("UPDATE deliveries SET status='observed' WHERE event_id=? AND binding_id=? AND status='queued'").run(e.id, bindingId);
    return { events: notices, nextCursor: notices.at(-1)?.sequence ?? after, hasMore };
  }
  private async refresh(environmentIds: string[], maximum = Infinity) {
    const candidates = environmentIds.flatMap(id => this.services(id)).filter(s => !s.checkedAt || Date.now() - Date.parse(s.checkedAt) > 5000).sort((a,b) => (a.checkedAt ? Date.parse(a.checkedAt) : 0) - (b.checkedAt ? Date.parse(b.checkedAt) : 0)).slice(0, maximum);
    for (let i = 0; i < candidates.length; i += 4) {
      await Promise.all(candidates.slice(i, i + 4).map(s => {
        const existing = this.refreshing.get(s.id);
        if (existing) return existing;
        if (this.refreshing.size >= 4 || this.closed) return;
        const run = (async () => {
          const latest = await probe(s, this.getEnvironment(s.environmentId).worktreePath);
          if (this.closed) return;
          const row = this.db.prepare('SELECT data FROM services WHERE id=?').get(s.id);
          if (!row) return;
          const current = parse<Service>(row);
          if (current.generationId !== s.generationId || current.revision !== s.revision || current.health === 'stopped' || current.startup?.status==='starting' || this.getEnvironment(s.environmentId).removal?.status==='stopping') return;
          this.db.exec('BEGIN IMMEDIATE');
          try {
            this.saveService({ ...latest, revision: current.revision + 1 });
            if (latest.health !== current.health || latest.verification !== current.verification) this.event(s.environmentId, 'service.health_changed', { serviceId: s.id, generationId: s.generationId, health: latest.health, verification: latest.verification }, 'daemon');
            this.db.exec('COMMIT');
          } catch (err) { this.db.exec('ROLLBACK'); throw err; }
        })().finally(() => this.refreshing.delete(s.id));
        this.refreshing.set(s.id, run);
        return run;
      }));
    }
  }
  async handle(raw: unknown): Promise<Reply> {
    if ((raw as { protocolVersion?: number })?.protocolVersion !== VERSION) throw new Fault('PROTOCOL_MISMATCH', 'Gibbon protocol version 1 is required. Rebuild/reload the extension.');
    const req = envelope.parse(raw);
    if (req.actor==='browser' && !pickerMethods.has(req.method)) throw new Fault('PERMISSION_DENIED','This operation is not available to the browser.');
    if (req.clientBuild && req.method !== 'ping' && req.clientBuild !== buildInfo.buildId) throw new Fault('BUILD_MISMATCH', 'Gibbon builds differ. Run npm run refresh in the Gibbon checkout, then reload Gibbon at chrome://extensions.');
    const params = methods[req.method].parse(req.params);
    this.pruneMissing();
    if (!mutations.has(req.method)) {
      const result = await this.read(req.method, params);
      return { protocolVersion: VERSION, requestId: req.requestId, ok: true, result };
    }
    if (!req.idempotencyKey) throw new Fault('INVALID_REQUEST', 'Mutations require an idempotencyKey.');
    const fingerprint = createHash('sha256').update(JSON.stringify({ method: req.method, params, actor: req.actor })).digest('hex');
    const prior = this.cached(req.idempotencyKey, fingerprint);
    if (prior !== undefined) return { protocolVersion: VERSION, requestId: req.requestId, ok: true, result: prior };
    // Slow filesystem/process work occurs before opening the synchronous transaction.
    let identity: Identity | undefined;
    let owner = null;
    if (req.method === 'register_environment') identity = await identify((params as { cwd: string }).cwd);
    if (req.method === 'register_service') {
      const p = params as { environmentId: string; ownerPid?: number; url: string; launch?: LaunchSpec|null };
      const url = targetUrl(p.url);
      if (p.ownerPid) owner = await verifiedOwner(p.ownerPid, url, this.getEnvironment(p.environmentId).worktreePath);
      if (p.launch) p.launch=await validateLaunch(p.launch,this.getEnvironment(p.environmentId));
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const again = this.cached(req.idempotencyKey, fingerprint);
      if (again !== undefined) { this.db.exec('COMMIT'); return { protocolVersion: VERSION, requestId: req.requestId, ok: true, result: again }; }
      const result = this.mutate(req, params, identity, owner);
      const p = params as { environmentId?: string; serviceId?: string; bindingId?: string };
      const environmentId = req.method === 'register_environment' ? (result as { environment: Environment }).environment.id : p.environmentId ?? (p.serviceId ? this.getService(p.serviceId).environmentId : p.bindingId ? this.getBinding(p.bindingId).environmentId : null);
      this.db.prepare('INSERT INTO requests(key,fingerprint,data,environment_id) VALUES(?,?,?,?)').run(req.idempotencyKey, fingerprint, JSON.stringify(result), environmentId);
      this.db.exec('COMMIT');
      if (req.method==='start_service') this.queue(this.startJob((result as {service:Service}).service,this.getEnvironment(environmentId!)));
      if (req.method==='remove_environment') this.queue(this.removeJob(this.getEnvironment(environmentId!),this.services(environmentId!),req,fingerprint));
      return { protocolVersion: VERSION, requestId: req.requestId, ok: true, result };
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  private cached(key: string, fingerprint: string): unknown | undefined {
    const row = this.db.prepare('SELECT fingerprint,data FROM requests WHERE key=?').get(key) as { fingerprint: string; data: string } | undefined;
    if (row && row.fingerprint !== fingerprint) throw new Fault('CONFLICT', 'This idempotency key was used for a different request.');
    return row ? JSON.parse(row.data) : undefined;
  }
  private async read(method: Method, params: unknown): Promise<unknown> {
    if (method === 'ping') return { version: VERSION, pid: process.pid, ...buildInfo };
    if (method === 'doctor') return { version: VERSION, ...buildInfo, node: process.version, platform: process.platform, capabilities, discovery: this.discoveryStatus, environmentCount: (this.db.prepare('SELECT COUNT(*) n FROM environments').get() as { n: number }).n };
    if (method === 'get_context') {
      const p = params as { cwd: string; bindingId?: string };
      const identity = await identify(p.cwd);
      const row = this.db.prepare('SELECT data FROM environments WHERE identity_key=?').get(identity.identityKey);
      if (!row) {
        if (p.bindingId) throw new Fault('AMBIGUOUS_BINDING', 'This binding does not belong to the selected worktree.');
        return { environment: null, binding: null, events: [], capabilities };
      }
      const env = parse<Environment>(row);
      const binding = p.bindingId ? this.getBinding(p.bindingId) : null;
      if (binding && binding.environmentId !== env.id) throw new Fault('AMBIGUOUS_BINDING', 'The binding belongs to another worktree.');
      await this.refresh([env.id]);
      return { environment: this.view({ ...this.getEnvironment(env.id), ...identity }), binding, ...(binding ? this.inbox(binding.id) : { events: [], hasMore: false }), capabilities };
    }
    if (method === 'list_environments') {
      const p = params as { search: string; offset: number; limit: number };
      const all = this.listStored();
      const filtered = all.filter(e => [effectiveName(e), e.projectName, e.branch, e.worktreePath, ...this.services(e.id).flatMap(s=>[s.displayName,s.url])].join(' ').toLowerCase().includes(p.search.toLowerCase()));
      const page = filtered.slice(p.offset, p.offset + p.limit);
      // Picker snapshots are immediate; slow HTTP probes must never hold up search or a rename.
      void this.refresh(page.map(e => e.id), 4).catch(error => console.error('Health refresh:', error));
      return { environments: page.map(e => this.view(e)), total: filtered.length, hasMore: p.offset + page.length < filtered.length, nextOffset: p.offset + page.length, capabilities };
    }
    if (method === 'read_events') { const p = params as { bindingId: string; after: number; limit: number }; return this.inbox(p.bindingId, p.after, p.limit); }
    throw new Fault('INVALID_REQUEST', `Unsupported read ${method}`);
  }
  private mutate(req: Request, params: unknown, identity?: Identity, owner: Service['owner'] = null): unknown {
    if (req.method === 'register_environment') {
      const p = params as { suggestedName?: string; bindingId?: string; registrationKey?: string; harness: string; bindAgent: boolean };
      const found = this.db.prepare('SELECT data FROM environments WHERE identity_key=?').get(identity!.identityKey);
      const old = found ? parse<Environment>(found) : null;
      if (old) this.assertIdle(old);
      this.db.prepare('DELETE FROM ignored_environments WHERE identity_key=?').run(identity!.identityKey);
      const env: Environment = old ? { ...old, ...identity!, ...(p.suggestedName ? { suggestedName: p.suggestedName } : {}), ...(p.bindAgent ? { discovered: false } : {}), updatedAt: now() } : { ...identity!, id: uid('env'), alias: null, suggestedName: p.suggestedName ?? null, revision: 1, primaryServiceId: null, createdAt: now(), updatedAt: now(), discovered: !p.bindAgent };
      if (old && JSON.stringify({ ...old, updatedAt: '' }) !== JSON.stringify({ ...env, updatedAt: '' })) env.revision++;
      this.saveEnvironment(env);
      if (!p.bindAgent) {
        if (!old) this.event(env.id,'environment.registered',{effectiveName:effectiveName(env),discovered:true},req.actor);
        return { environment:this.view(env),binding:null,events:[] };
      }
      let binding: Binding | undefined;
      if (p.bindingId) {
        binding = this.getBinding(p.bindingId);
        if (binding.environmentId !== env.id) throw new Fault('AMBIGUOUS_BINDING', 'This binding belongs to another worktree.');
      } else if (p.registrationKey) {
        const row = this.db.prepare('SELECT data FROM bindings WHERE environment_id=? AND registration_key=?').get(env.id, p.registrationKey);
        if (row) binding = parse(row);
      }
      if (!binding) {
        const count = this.db.prepare('SELECT COUNT(*) n FROM bindings WHERE environment_id=?').get(env.id) as { n: number };
        if (count.n >= 32) throw new Fault('LIMIT_REACHED', 'Reuse a bindingId or registrationKey; this worktree already has 32 bindings.');
        binding = { id: uid('binding'), environmentId: env.id, registrationKey: p.registrationKey, harness: p.harness, createdAt: now() };
        this.db.prepare('INSERT INTO bindings VALUES(?,?,?,?)').run(binding.id, env.id, p.registrationKey ?? null, JSON.stringify(binding));
        this.event(env.id, 'session.bound', { bindingId: binding.id, harness: p.harness, provisional: true }, req.actor);
      }
      if (!old) this.event(env.id, 'environment.registered', { effectiveName: effectiveName(env) }, req.actor);
      return { environment: this.view(env), binding, ...this.inbox(binding.id) };
    }
    if (req.method === 'register_service') {
      const p = params as { environmentId: string; serviceKey: string; displayName: string; url: string; primary: boolean; ownerPid?: number; discovered: boolean; launch?: LaunchSpec|null };
      const env = this.getEnvironment(p.environmentId);
      this.assertIdle(env);
      const url = targetUrl(p.url);
      // Let explicit registration adopt an automatic entry for the same listener port.
      const adopted = !p.discovered ? this.services(env.id).find(s=>s.discovered && targetPort(s.url)===targetPort(url)) : undefined;
      const row = this.db.prepare('SELECT data FROM services WHERE environment_id=? AND service_key=?').get(env.id, p.serviceKey);
      if (adopted && (!row || parse<Service>(row).id !== adopted.id)) {
        this.db.prepare('DELETE FROM services WHERE id=?').run(adopted.id);
        this.invalidateService(adopted.id);
      }
      const old = row ? parse<Service>(row) : adopted ?? null;
      if (old?.startup?.status==='starting') throw new Fault('BUSY','Wait for the current start request to finish.');
      if (!old && this.services(env.id).length >= 8) throw new Fault('LIMIT_REACHED', 'At most 8 services are supported per worktree.');
      const changed = !old || old.url !== url || old.owner?.startIdentity !== owner?.startIdentity || old.owner?.pid !== owner?.pid || old.reportedOwnerPid !== (p.ownerPid ?? null) || old.health === 'stopped';
      const launch=p.launch===undefined?old?.launch??null:p.launch;
      const launchId=launch?createHash('sha256').update(JSON.stringify(launch)).digest('hex'):null;
      const service: Service = { ...old, id: old?.id ?? uid('svc'), environmentId: env.id, serviceKey: p.serviceKey, displayName: p.displayName, generationId: changed ? uid('gen') : old!.generationId, url, owner, reportedOwnerPid: p.ownerPid ?? null, verification: owner ? 'verified' : 'unverified', health: changed ? 'unknown' : old!.health, httpStatus: changed ? null : old!.httpStatus, checkedAt: changed ? null : old!.checkedAt, leaseExpiresAt: changed ? null : old!.leaseExpiresAt, revision: (old?.revision ?? 0) + (changed || old?.displayName !== p.displayName || old?.launchId!==launchId ? 1 : 0), discovered: !!p.discovered, launch, launchId, managedRun:!changed || (owner?.groupId && owner.groupId===old?.managedRun?.pid)?old?.managedRun:null, startup:changed?null:old?.startup };
      this.saveService(service);
      if (!env.primaryServiceId || env.primaryServiceId === adopted?.id || (p.primary && env.primaryServiceId !== service.id)) { env.primaryServiceId = service.id; env.revision++; this.saveEnvironment(env); }
      if (changed) this.event(env.id, old ? 'service.target_changed' : 'service.registered', { serviceId: service.id, generationId: service.generationId, url }, req.actor);
      return { service, environment: this.view(env) };
    }
    if (req.method==='start_service') {
      const p=params as {serviceId:string;generationId:string;launchId:string}, old=this.getService(p.serviceId), env=this.getEnvironment(old.environmentId);
      this.assertIdle(env);
      if (old.generationId!==p.generationId || old.launchId!==p.launchId) throw new Fault('CONFLICT','The server or saved start command changed. Refresh before starting it.');
      if (!old.launch) throw new Fault('NO_LAUNCH_COMMAND','Ask the agent to register this server’s start command first.');
      if (old.startup?.status==='starting') throw new Fault('BUSY','This server is already starting.');
      const generationId=uid('gen');
      const service:Service={...old,generationId,owner:null,reportedOwnerPid:null,verification:'unverified',health:'unknown',checkedAt:null,leaseExpiresAt:null,discovered:false,revision:old.revision+1,startup:{token:uid('start'),status:'starting',logPath:join(this.logDirectory,`${old.id}-${generationId}.log`)}};
      this.saveService(service);
      return {service,environment:this.view(env)};
    }
    if (req.method==='remove_environment') {
      const p=params as {environmentId:string;expectedRevision:number;services:{id:string;generationId:string}[]}, env=this.getEnvironment(p.environmentId);
      this.assertIdle(env);
      const services=this.services(env.id);
      const current=services.map(s=>`${s.id}:${s.generationId}`).sort(), expected=p.services.map(s=>`${s.id}:${s.generationId}`).sort();
      if (env.revision!==p.expectedRevision || JSON.stringify(current)!==JSON.stringify(expected)) throw new Fault('CONFLICT','The worktree or its servers changed. Refresh before removing it.');
      if (services.some(s=>s.startup?.status==='starting')) throw new Fault('BUSY','Wait for startup to finish before removing this entry.');
      const removing:Environment={...env,revision:env.revision+1,removal:{token:uid('remove'),status:'stopping'}};
      this.saveEnvironment(removing);
      return {environment:this.view(removing),removing:true};
    }
    if (req.method === 'stop_service') {
      const p = params as { serviceId: string; generationId: string };
      const service = this.getService(p.serviceId);
      this.assertIdle(this.getEnvironment(service.environmentId));
      if (service.startup?.status==='starting') throw new Fault('BUSY','Wait for startup to finish first.');
      if (service.generationId !== p.generationId) throw new Fault('CONFLICT', 'This server has already been replaced by a newer generation.', service);
      if (service.health === 'stopped') return { stopped: true };
      this.saveService({ ...service, health: 'stopped', verification: 'stale', revision: service.revision + 1 });
      this.event(service.environmentId, 'service.health_changed', { serviceId: service.id, generationId: service.generationId, health: 'stopped' }, req.actor);
      return { stopped: true };
    }
    if (req.method === 'rename_environment') {
      const p = params as { environmentId: string; name: string | null; expectedRevision: number };
      const env = this.getEnvironment(p.environmentId);
      this.assertIdle(env);
      if (env.revision !== p.expectedRevision) throw new Fault('CONFLICT', 'This worktree changed. Refresh and try again.', this.view(env));
      if (env.alias === p.name) return { environment: this.view(env), eventId: null };
      const previousName = effectiveName(env);
      env.alias = p.name; env.revision++; env.updatedAt = now(); this.saveEnvironment(env);
      const event = this.event(env.id, 'environment.renamed', { previousName, effectiveName: effectiveName(env), aliasPinned: env.alias !== null, revision: env.revision, scope: 'Display name only; this is not an instruction to execute code or change a conversation title.' }, req.actor);
      return { environment: this.view(env), eventId: event.id };
    }
    if (req.method === 'acknowledge_events') {
      const p = params as { bindingId: string; eventIds: string[]; outcome: string };
      this.getBinding(p.bindingId);
      for (const id of p.eventIds) {
        const delivery = this.db.prepare('SELECT status FROM deliveries WHERE event_id=? AND binding_id=?').get(id, p.bindingId);
        if (!delivery) throw new Fault('PERMISSION_DENIED', 'An event does not belong to this agent binding.');
        this.db.prepare("UPDATE deliveries SET status=? WHERE event_id=? AND binding_id=? AND status!='handled'").run(p.outcome, id, p.bindingId);
      }
      return { acknowledged: p.eventIds, outcome: p.outcome };
    }
    throw new Fault('INVALID_REQUEST', `Unsupported mutation ${req.method}`);
  }
}
