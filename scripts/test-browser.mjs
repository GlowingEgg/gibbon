// Runs the real popup against the real SQLite registry through a test-only IPC adapter.
// The production native bridge is exercised separately by test:smoke.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fixtureRegistry } from './fixture.mjs';
import { rpcRequest } from '../dist/transport.js';
import { execFileSync } from 'node:child_process';
const fullPage=process.argv.includes('--page');
const lifecycle={starts:0,stops:0,stoppedServices:[],failNext:true};
const fixture = await fixtureRegistry({actions:{
  start:async(_service,env,logPath,onSpawn)=>{lifecycle.starts++;if(lifecycle.failNext){lifecycle.failNext=false;throw new Error('Fixture startup failed');}const run={pid:2147483000,startIdentity:'fixture-launcher',logPath};onSpawn(run);return {owner:{pid:2147483001,startIdentity:'fixture-listener',groupId:run.pid,cwd:env.worktreePath},run,httpStatus:200};},
  stop:async services=>{lifecycle.stops++;lifecycle.stoppedServices=services.map(s=>s.id);},
}});
let browser;
try {
  const clone=join(fixture.directory,'other-project');
  execFileSync('git',['clone','--quiet',fixture.main,clone]);
  const extra=await fixture.call('register_environment',{cwd:clone,suggestedName:'Other project task'});
  await fixture.call('register_service',{environmentId:extra.environment.id,url:'http://localhost:4320'});
  const api=await fixture.call('register_service',{environmentId:fixture.a.environment.id,url:'http://localhost:4319',serviceKey:'api',displayName:'API'});
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: fullPage?1440:448, height: fullPage?1000:690 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = []; page.on('pageerror',e=>errors.push(e.message));
  const opened=[];let snapshots=0;
  const storage={recent:{}};
  await page.exposeBinding('testStorageGet',async()=>storage);
  await page.exposeBinding('testStorageSet',async(_source,values)=>Object.assign(storage,values));
  await page.exposeBinding('testMessage', async (_source,message) => {
    try {
      if(message.type==='preferences')return {ok:true,result:storage};
      if(message.type==='saveProjectView'){storage.projectView=message.projectView;return {ok:true,result:{}};}
      if(message.type==='snapshot') {snapshots++;return {ok:true,result:{...(await fixture.call('list_environments',{})),tabState:[]}};}
      if(message.type==='rename') return await fixture.registry.handle(rpcRequest('rename_environment',{environmentId:message.environmentId,name:message.name,expectedRevision:message.expectedRevision},'browser'));
      if(message.type==='start')return await fixture.registry.handle(rpcRequest('start_service',{serviceId:message.serviceId,generationId:message.generationId,launchId:message.launchId},'browser'));
      if(message.type==='remove')return await fixture.registry.handle(rpcRequest('remove_environment',{environmentId:message.environmentId,expectedRevision:message.expectedRevision,services:message.services},'browser'));
      if(message.type==='open'){opened.push(message);return {ok:true,result:{outcome:'opened'}};}
      return {ok:true,result:{}};
    }catch(error){return {ok:false,error:{code:error.code,message:error.message}};}
  });
  await page.addInitScript(() => {
    // Only this isolated test page gets the adapter; it is never bundled into the extension.
    window.chrome={runtime:{sendMessage:async (_id,message)=>{const reply=await window.testMessage(message);if(message.type==='open')window.lastTestOpen=message;return reply;}},storage:{local:{get:async()=>window.testStorageGet(),set:async values=>window.testStorageSet(values)}}};
    window.close=()=>{};
  });
  await page.route('http://gibbon.test/**',async route=>{
    const path = new URL(route.request().url()).pathname.slice(1) || 'popup.html';
    if(!['dashboard.html','dashboard.css','popup.html','popup.css','popup.js','model.js','client.js','identity.js','assets/canopy.png'].includes(path))return route.abort();
    await route.fulfill({body:await readFile(join('extension',path)),contentType:({'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png'})[extname(path)]});
  });
  await page.goto('http://gibbon.test/'+(fullPage?'dashboard.html':'popup.html'));
  await page.getByRole('heading',{name:'Fix document uploads',exact:true}).waitFor();
  assert.equal(await page.locator('.preview').count(),3);
  assert.equal(await page.locator('.project-group').count(),2);
  assert.deepEqual(await page.locator('.project-count').allTextContents(),['2 worktrees','1 worktree']);
  assert.equal(await page.locator('select').count(),0);
  assert.equal(await page.locator('.open-preview').count(),3);
  assert.equal(await page.locator('.service-link').count(),1);
  assert.equal(await page.locator('#search').evaluate(e=>document.activeElement===e),!fullPage);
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
  await page.screenshot({path:fullPage?'.test-output/dashboard.png':'.test-output/popup.png'});
  // Hidden dashboard tabs must not keep polling the helper. On visibility,
  // refresh immediately; a periodic render must retain keyboard action focus.
  if(fullPage) {
    await page.clock.install();
    await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:true}));
    const before=snapshots;await page.clock.fastForward(60000);assert.equal(snapshots,before);
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
    await page.waitForFunction(()=>document.querySelectorAll('.preview').length===3);
    assert.ok(snapshots>before);
    const button=page.getByRole('button',{name:'Rename Fix document uploads',exact:true});await button.focus();
    await page.clock.fastForward(16000);
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Rename Fix document uploads');
    await page.clock.resume();await page.locator('#search').focus();
  }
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
  const contextNow=await fixture.call('get_context',{cwd:fixture.main});
  const web=contextNow.environment.services.find(s=>s.id===contextNow.environment.primaryServiceId);
  await fixture.call('register_service',{environmentId:fixture.a.environment.id,serviceKey:web.serviceKey,url:web.url,launch:{executable:process.execPath,args:['dev.js'],cwd:fixture.main}});
  await fixture.call('stop_service',{serviceId:web.id,generationId:web.generationId});
  await page.reload();
  await page.getByRole('button',{name:'Start Web for Redesign the dashboard',exact:true}).click();
  await page.getByText('Web: Fixture startup failed',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Open Web for Redesign the dashboard',exact:true}).isEnabled(),false);
  await page.getByRole('button',{name:'Start Web for Redesign the dashboard',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Open Web for Redesign the dashboard"]')?.title.includes('HTTP reachable'));
  assert.equal(lifecycle.starts,2);
  await page.getByRole('button',{name:'Remove Redesign the dashboard from Gibbon',exact:true}).click();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(lifecycle.stops,0);
  await page.getByRole('button',{name:'Remove Redesign the dashboard from Gibbon',exact:true}).click();
  await page.getByRole('button',{name:'Stop and remove',exact:true}).click();
  await page.waitForFunction(id=>![...document.querySelectorAll('.preview')].some(e=>e.dataset.id===id),fixture.a.environment.id);
  assert.equal(lifecycle.stops,1);assert.equal(lifecycle.stoppedServices.length,2);
  assert.equal((await fixture.call('get_context',{cwd:fixture.main})).environment,null);
  assert.deepEqual(errors,[]);
  console.log(`Passed: ${fullPage?'full-page dashboard':'popup'} renders real worktrees; collapse/order/search, rename/inbox, primary/secondary opening, Start failure/retry and Cancel/Stop-and-remove pass.${fullPage?' Hidden refresh and focus retention pass.':''}`);
} finally {await browser?.close();await fixture.cleanup();}
