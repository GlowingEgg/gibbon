// Runs the real popup against the real SQLite registry through a test-only IPC adapter.
// The production native bridge is exercised separately by test:smoke.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fixtureRegistry } from './fixture.mjs';
import { rpcRequest } from '../dist/transport.js';
import { execFileSync } from 'node:child_process';
const fixture = await fixtureRegistry();
let browser;
try {
  const clone=join(fixture.directory,'other-project');
  execFileSync('git',['clone','--quiet',fixture.main,clone]);
  const extra=await fixture.call('register_environment',{cwd:clone,suggestedName:'Other project task'});
  await fixture.call('register_service',{environmentId:extra.environment.id,url:'http://localhost:4320'});
  const api=await fixture.call('register_service',{environmentId:fixture.a.environment.id,url:'http://localhost:4319',serviceKey:'api',displayName:'API'});
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 448, height: 690 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = []; page.on('pageerror',e=>errors.push(e.message));
  const opened=[];
  const storage={recent:{}};
  await page.exposeBinding('testStorageGet',async()=>storage);
  await page.exposeBinding('testStorageSet',async(_source,values)=>Object.assign(storage,values));
  await page.exposeBinding('testMessage', async (_source,message) => {
    try {
      if(message.type==='snapshot') return {ok:true,result:{...(await fixture.call('list_environments',{})),tabState:[]}};
      if(message.type==='rename') return await fixture.registry.handle(rpcRequest('rename_environment',{environmentId:message.environmentId,name:message.name,expectedRevision:message.expectedRevision},'browser'));
      if(message.type==='open'){opened.push(message);return {ok:true,result:{outcome:'opened'}};}
      return {ok:true,result:{}};
    }catch(error){return {ok:false,error:{code:error.code,message:error.message}};}
  });
  await page.addInitScript(() => {
    // Only this isolated test page gets the adapter; it is never bundled into the extension.
    window.chrome={runtime:{sendMessage:async message=>{const reply=await window.testMessage(message);if(message.type==='open')window.lastTestOpen=message;return reply;}},storage:{local:{get:async()=>window.testStorageGet(),set:async values=>window.testStorageSet(values)}}};
    window.close=()=>{};
  });
  await page.route('http://gibbon.test/**',async route=>{
    const path = new URL(route.request().url()).pathname.slice(1) || 'popup.html';
    if(!['popup.html','popup.css','popup.js','model.js','assets/canopy.png'].includes(path))return route.abort();
    await route.fulfill({body:await readFile(join('extension',path)),contentType:({'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png'})[extname(path)]});
  });
  await page.goto('http://gibbon.test/popup.html');
  await page.getByRole('heading',{name:'Fix document uploads',exact:true}).waitFor();
  assert.equal(await page.locator('.preview').count(),3);
  assert.equal(await page.locator('.project-group').count(),2);
  assert.deepEqual(await page.locator('.project-count').allTextContents(),['2 worktrees','1 worktree']);
  assert.equal(await page.locator('select').count(),0);
  assert.equal(await page.locator('.open-preview').count(),3);
  assert.equal(await page.locator('.service-link').count(),1);
  assert.equal(await page.locator('#search').evaluate(e=>document.activeElement===e),true);
  await page.getByRole('button',{name:'Collapse app',exact:true}).click();
  assert.equal(await page.locator('.preview').count(),1);
  assert.equal(await page.getByRole('button',{name:'Expand app',exact:true}).getAttribute('aria-expanded'),'false');
  await page.reload();
  await page.getByRole('button',{name:'Expand app',exact:true}).waitFor();
  assert.equal(await page.locator('.preview').count(),1);
  await page.locator('#search').fill('uploads');
  assert.equal(await page.locator('.preview').count(),1);
  assert.equal(await page.locator('.preview').getAttribute('data-id'),fixture.b.environment.id);
  await page.locator('#search').fill('');
  assert.equal(await page.locator('.preview').count(),1);
  await page.getByRole('button',{name:'Expand app',exact:true}).click();
  await page.getByRole('button',{name:'Move other-project up',exact:true}).click();
  assert.deepEqual(await page.locator('.project-heading').allTextContents(),['other-project','app']);
  await page.reload();
  await page.getByRole('button',{name:'Collapse other-project',exact:true}).waitFor();
  assert.deepEqual(await page.locator('.project-heading').allTextContents(),['other-project','app']);
  await page.getByRole('button',{name:'Move other-project down',exact:true}).click();
  await page.getByRole('button',{name:'Collapse app',exact:true}).click();
  await page.getByRole('button',{name:'Collapse other-project',exact:true}).click();
  assert.equal(await page.locator('#empty').isVisible(),false);
  assert.equal(await page.locator('.preview').count(),0);
  await page.getByRole('button',{name:'Expand app',exact:true}).click();
  await page.getByRole('button',{name:'Expand other-project',exact:true}).click();
  await page.locator('#search').focus();
  await mkdir('.test-output',{recursive:true});
  await page.screenshot({path:'.test-output/popup.png'});
  await page.locator('#search').press('ArrowDown');
  assert.equal(await page.locator('.preview.selected').getAttribute('data-id'),fixture.a.environment.id);
  await page.getByRole('button',{name:'Open API for Redesign the dashboard',exact:true}).click();
  assert.equal(opened.at(-1).serviceId,api.service.id);
  await page.locator('#search').fill('4319');
  assert.equal(await page.locator('.preview').count(),1);
  assert.equal(await page.locator('.preview').getAttribute('data-id'),fixture.a.environment.id);
  await page.locator('#search').fill('');
  await page.getByRole('button',{name:'Rename Fix document uploads',exact:true}).click();
  await page.getByLabel('Display name',{exact:true}).fill('Uploads — ready to review');
  await page.getByRole('button',{name:'Save name',exact:true}).click();
  await page.getByRole('heading',{name:'Uploads — ready to review',exact:true}).waitFor();
  const contextPacket = await fixture.call('get_context',{cwd:fixture.other,bindingId:fixture.b.binding.id});
  const event=contextPacket.events.find(e=>e.type==='environment.renamed');
  assert.equal(event.payload.effectiveName,'Uploads — ready to review');
  await fixture.call('acknowledge_events',{bindingId:fixture.b.binding.id,eventIds:[event.id]});
  await page.locator('#search').fill('DASH');
  assert.equal(await page.locator('.preview').count(),1);
  await page.locator('#search').press('Enter');
  await page.waitForFunction(id=>window.lastTestOpen?.serviceId===id,(await fixture.call('get_context',{cwd:fixture.main})).environment.primaryServiceId);
  assert.equal(opened.at(-1).environmentId,fixture.a.environment.id);
  assert.equal(opened.at(-1).serviceId,(await fixture.call('get_context',{cwd:fixture.main})).environment.primaryServiceId);
  await page.locator('#search').fill('No matching task');
  await page.getByRole('heading',{name:'No matching previews'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('Passed: popup renders real worktrees, rename reaches the exact agent inbox, acknowledgment persists, search and keyboard opening select the right preview. Screenshot: .test-output/popup.png');
} finally {await browser?.close();await fixture.cleanup();}
