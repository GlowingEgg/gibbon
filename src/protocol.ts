import { z } from 'zod';
import { randomUUID } from 'node:crypto';

export const VERSION = 1;
export const MAX_BYTES = 512 * 1024;
export const HOST_NAME = 'dev.gibbon.bridge';
const id = z.string().min(1).max(160);
const name = z.string().trim().min(1).max(160).refine(s => !/[\x00-\x1f\x7f]/.test(s), 'Control characters are not allowed');
const cwd = z.string().min(1).max(4096);
export const launchSpec = z.object({ executable: z.string().min(1).max(4096).startsWith('/').refine(s=>!s.includes('\0'),'NUL is not allowed'), args: z.array(z.string().max(4096).refine(s=>!s.includes('\0'),'NUL is not allowed')).max(64).default([]), cwd });
export const methods = {
  ping: z.object({}),
  get_context: z.object({ cwd, bindingId: id.optional() }),
  register_environment: z.object({ cwd, suggestedName: name.optional(), bindingId: id.optional(), registrationKey: id.optional(), harness: z.enum(['codex', 'claude', 'other']).default('other'), bindAgent: z.boolean().default(true) }),
  register_service: z.object({ environmentId: id, serviceKey: z.string().regex(/^[a-z0-9_-]{1,40}$/).default('web'), displayName: name.default('Web'), url: z.string().max(4096), ownerPid: z.number().int().positive().optional(), primary: z.boolean().default(false), launch: launchSpec.nullable().optional() }),
  start_service: z.object({ serviceId: id, generationId: id, launchId: id }),
  remove_environment: z.object({ environmentId: id, expectedRevision: z.number().int().positive(), services: z.array(z.object({ id, generationId: id })).max(8) }),
  stop_service: z.object({ serviceId: id, generationId: id }),
  rename_environment: z.object({ environmentId: id, name: name.nullable(), expectedRevision: z.number().int().positive() }),
  list_environments: z.object({ search: z.string().max(160).default(''), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) }),
  read_events: z.object({ bindingId: id, after: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) }),
  acknowledge_events: z.object({ bindingId: id, eventIds: z.array(id).min(1).max(100), outcome: z.enum(['handled', 'observed']).default('handled') }),
  doctor: z.object({}),
};
export type Method = keyof typeof methods;
export const pickerMethods = new Set<Method>(['ping','list_environments','rename_environment','doctor','start_service','remove_environment']);
export type Params<M extends Method> = z.input<(typeof methods)[M]>;
export const mutations = new Set<Method>(['register_environment', 'register_service', 'start_service', 'remove_environment', 'stop_service', 'rename_environment', 'acknowledge_events']);
export const envelope = z.object({ protocolVersion: z.literal(VERSION), clientBuild: id.optional(), requestId: id, idempotencyKey: id.optional(), method: z.enum(Object.keys(methods) as [Method, ...Method[]]), params: z.unknown(), actor: z.enum(['agent', 'browser', 'cli']).default('cli') });
export type Request = z.infer<typeof envelope>;
export type Reply = { protocolVersion: 1; requestId: string; ok: true; result: unknown } | { protocolVersion: 1; requestId: string; ok: false; error: { code: string; message: string; details?: unknown } };
export class Fault extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}
export const uid = (prefix: string) => `${prefix}_${randomUUID()}`;
export function failure(error: unknown, requestId = 'invalid'): Reply {
  const e = error instanceof Fault ? error : error instanceof z.ZodError ? new Fault('INVALID_REQUEST', error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')) : new Fault('INTERNAL_ERROR', 'Gibbon could not complete the request. See daemon.log.');
  return { protocolVersion: VERSION, requestId, ok: false, error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } };
}
export function targetUrl(value: string): string {
  let u: URL;
  try { u = new URL(value); } catch { throw new Fault('INVALID_TARGET', 'Use a loopback HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password) throw new Fault('INVALID_TARGET', 'Only localhost, 127.0.0.1, and ::1 HTTP(S) previews without credentials are supported.');
  return u.href;
}
export function targetPort(value: string): string { const url = new URL(value); return url.port || (url.protocol === 'https:' ? '443' : '80'); }
