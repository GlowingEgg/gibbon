import { HOST_NAME, MAX_BYTES, Fault, failure, envelope, methods, mutations, type Reply } from './protocol.js';
import { ensureDaemon, exchange } from './transport.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { root } from './paths.js';

export function extensionId() {
  const manifest = JSON.parse(readFileSync(join(root, 'extension/manifest.json'), 'utf8')) as { key: string };
  return createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
}
export function encodeFrame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value));
  if (payload.length > MAX_BYTES) throw new Fault('TOO_LARGE', 'Native message exceeds 512 KiB.');
  const header = Buffer.alloc(4); header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}
export class FrameReader {
  private buffer = Buffer.alloc(0);
  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const values: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE();
      if (!length || length > MAX_BYTES) throw new Fault('TOO_LARGE', 'Invalid native frame length.');
      if (this.buffer.length < length + 4) break;
      try { values.push(JSON.parse(this.buffer.subarray(4, length + 4).toString('utf8'))); }
      catch { throw new Fault('INVALID_REQUEST', 'Native frame is not valid JSON.'); }
      this.buffer = this.buffer.subarray(length + 4);
    }
    return values;
  }
  finish() { if (this.buffer.length) throw new Fault('INVALID_REQUEST', 'Incomplete native frame.'); }
}
export async function nativeHost(origin: string | undefined) {
  if (origin !== `chrome-extension://${extensionId()}/`) throw new Fault('PERMISSION_DENIED', `This ${HOST_NAME} host only accepts its configured Chrome extension.`);
  const reader = new FrameReader();
  const allowed = new Set(['ping', 'list_environments', 'rename_environment', 'doctor']);
  let chain = Promise.resolve();
  let failed = false;
  process.stdin.on('data', (chunk: Buffer) => {
    if (failed) return;
    try {
      for (const raw of reader.push(chunk)) {
        chain = chain.then(async () => {
          let reply: Reply;
          try {
            const req = envelope.parse(raw);
            if (!allowed.has(req.method)) throw new Fault('PERMISSION_DENIED', 'This operation is not available to the browser.');
            methods[req.method].parse(req.params);
            if (mutations.has(req.method) && !req.idempotencyKey) throw new Fault('INVALID_REQUEST', 'A mutation key is required.');
            req.actor = 'browser';
            await ensureDaemon(); reply = await exchange(req);
          } catch (e) { reply = failure(e, (raw as { requestId?: string })?.requestId); }
          process.stdout.write(encodeFrame(reply));
        });
      }
    } catch (e) { failed = true; process.stdout.write(encodeFrame(failure(e))); process.stdin.destroy(); }
  });
  process.stdin.on('end', () => {
    try { reader.finish(); } catch (e) { process.stdout.write(encodeFrame(failure(e))); }
  });
}
