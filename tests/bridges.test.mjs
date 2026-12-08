import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FrameReader, encodeFrame, extensionId } from '../dist/native.js';
import { MAX_BYTES } from '../dist/protocol.js';
import { installation } from '../dist/install.js';

test('native framing handles fragmentation and rejects malformed, truncated, oversized messages', () => {
  const frame = encodeFrame({ requestId: 'one', name: '☘' }); const reader = new FrameReader();
  assert.deepEqual(reader.push(frame.subarray(0,2)), []);
  assert.deepEqual(reader.push(frame.subarray(2,8)), []);
  assert.deepEqual(reader.push(frame.subarray(8)), [{ requestId: 'one', name: '☘' }]); reader.finish();
  const multiple = new FrameReader(); assert.equal(multiple.push(Buffer.concat([frame,frame])).length,2);
  const huge = Buffer.alloc(4); huge.writeUInt32LE(MAX_BYTES+1); assert.throws(() => new FrameReader().push(huge));
  const bad = Buffer.from([1,0,0,0,123]); assert.throws(() => new FrameReader().push(bad));
  const short = new FrameReader(); short.push(frame.subarray(0,6)); assert.throws(() => short.finish());
});
test('MCP initialize and discovery use clean JSON-RPC stdout and expose the shared validated schema', async () => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning','dist/cli.js','mcp'], { stdio: ['pipe','pipe','pipe'] });
  let output = '', errors = ''; child.stdout.on('data', b => output += b); child.stderr.on('data', b => errors += b);
  child.stdin.end([{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26'}},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:2,method:'tools/list'}].map(JSON.stringify).join('\n')+'\n');
  await new Promise((resolve,reject)=>{child.once('exit',code=>code===0?resolve():reject(Error(errors)));child.once('error',reject);});
  const replies = output.trim().split('\n').map(JSON.parse);
  assert.equal(replies[0].result.serverInfo.name,'gibbon'); assert.equal(replies.length,2);
  const tools = replies[1].result.tools;
  assert.ok(tools.find(t=>t.name==='gibbon_register_service').inputSchema.required.includes('url'));
  assert.ok(tools.find(t=>t.name==='gibbon_get_context').inputSchema.properties.bindingId);
  assert.ok(!tools.some(t=>/conversation|shell/.test(t.name)));
  assert.equal(errors,'');
});

test('native bridge rejects non-picker methods before contacting the daemon', async () => {
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','dist/cli.js','native-host',`chrome-extension://${extensionId()}/`],{stdio:['pipe','pipe','pipe']});
  const chunks=[];child.stdout.on('data',b=>chunks.push(b));
  child.stdin.end(encodeFrame({protocolVersion:1,requestId:'not-allowed',method:'register_service',params:{},actor:'browser',idempotencyKey:'x'}));
  await new Promise((resolve,reject)=>{child.once('exit',code=>code===0?resolve():reject(Error(`Exited ${code}`)));child.once('error',reject);});
  const [reply]=new FrameReader().push(Buffer.concat(chunks));
  assert.equal(reply.error.code,'PERMISSION_DENIED');assert.equal(reply.requestId,'not-allowed');
});
test('installer preflights owned files, uses exact extension origin, and uninstalls without touching edits', async t => {
  const home = await mkdtemp(join(tmpdir(),'gibbon-install-')); t.after(()=>rm(home,{recursive:true,force:true}));
  const plan = await installation({home,dryRun:true});
  assert.equal(plan.files.length,7);
  const installed = await installation({home});
  const manifest = JSON.parse(await readFile(installed.files.find(p=>p.endsWith('dev.gibbon.bridge.json')),'utf8'));
  assert.deepEqual(manifest.allowed_origins,[`chrome-extension://${extensionId()}/`]);
  assert.ok(manifest.path.startsWith(home));
  await installation({home});
  const skill = installed.files.find(p=>p.endsWith('SKILL.md'));
  await writeFile(skill,'User-owned change');
  await assert.rejects(()=>installation({home}),e=>e.code==='CONFLICT');
  const removed = await installation({home,uninstall:true});
  assert.deepEqual(removed.preserved,[skill]); assert.equal(await readFile(skill,'utf8'),'User-owned change');
});
