// Real extension loading, cross-extension messaging and Chrome New Tab routing
// in disposable Chromium profiles. Only the native transport is a fixture.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MAIN_ID, NEW_TAB_ID } from '../extension/identity.js';
import { fixtureRegistry } from './fixture.mjs';
const temporary=await mkdtemp(join(tmpdir(),'gibbon-chrome-'));
const fixture=await fixtureRegistry();
let context;
try {
  const main=join(temporary,'main'),addon=resolve('dist/extension-new-tab');
  await cp('dist/extension',main,{recursive:true});
  let worker=await readFile(join(main,'worker.js'),'utf8');
  const start=worker.indexOf('function localCall('),end=worker.indexOf('const dispatch=',start);
  const snapshot=await fixture.call('list_environments',{});
  worker=worker.slice(0,start)+`globalThis.testSnapshot=${JSON.stringify(snapshot)};\nasync function localCall(method){ if(method!=='list_environments')throw new Error('Native fixture is read-only.');return structuredClone(globalThis.testSnapshot); }\n`+worker.slice(end);
  await writeFile(join(main,'worker.js'),worker);
  const launch=async(name,extensions)=>chromium.launchPersistentContext(join(temporary,name),{
    channel:'chromium',headless:true,viewport:{width:1440,height:1000},
    args:[`--disable-extensions-except=${extensions.join(',')}`,`--load-extension=${extensions.join(',')}`],
  });
  // Main alone cannot claim New Tab, even though it has a full-page dashboard.
  context=await launch('popup-only',[main]);
  console.log('Chromium:',context.browser()?.version());
  let page=await context.newPage();await page.goto('chrome://newtab/');
  assert.equal(await page.locator('#previews').count(),0);
  await page.goto(`chrome-extension://${MAIN_ID}/dashboard.html`);
  await page.getByRole('heading',{name:'Fix document uploads',exact:true}).waitFor();
  assert.equal(await page.locator('#search').evaluate(e=>document.activeElement===e),false);
  await context.close();context=null;

  // Start with a competing provider; adding/removing Gibbon must be optional.
  const provider=join(temporary,'provider');await mkdir(provider);
  await writeFile(join(provider,'manifest.json'),JSON.stringify({manifest_version:3,name:'Existing New Tab fixture',version:'1',chrome_url_overrides:{newtab:'existing.html'}}));
  await writeFile(join(provider,'existing.html'),'<title>Existing provider</title><h1>My existing New Tab</h1>');
  const manager=join(temporary,'manager');await mkdir(manager);
  await writeFile(join(manager,'manifest.json'),JSON.stringify({manifest_version:3,name:'Test extension controller',version:'1',permissions:['management'],background:{service_worker:'manager.js'}}));
  await writeFile(join(manager,'manager.js'),'globalThis.testController=true;');
  context=await launch('companion',[main,provider,addon,manager]);
  let managerWorker=context.serviceWorkers().find(w=>w.url().endsWith('/manager.js'));
  if(!managerWorker)managerWorker=await context.waitForEvent('serviceworker',w=>w.url().endsWith('/manager.js'));
  await managerWorker.evaluate(id=>chrome.management.setEnabled(id,false),NEW_TAB_ID);
  page=await context.newPage();await page.goto('chrome://newtab/');
  await page.getByRole('heading',{name:'My existing New Tab'}).waitFor();
  await managerWorker.evaluate(id=>chrome.management.setEnabled(id,true),NEW_TAB_ID);
  await page.goto('chrome://newtab/');
  await page.getByRole('heading',{name:'Fix document uploads',exact:true}).waitFor();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  assert.equal(await page.locator('#search').evaluate(e=>document.activeElement===e),false);
  // Actual companion -> main worker -> session mappings. Ignore client-supplied destinations.
  await context.route('http://localhost:4317/**',route=>route.fulfill({contentType:'text/html',body:'<title>Fixture preview</title><input id="draft" aria-label="Draft">'}));
  const newPagePromise=context.waitForEvent('page');
  await page.getByRole('button',{name:'Open Redesign the dashboard in a new tab',exact:true}).click();
  const draft=await newPagePromise;await draft.waitForURL('http://localhost:4317/');
  await draft.goto('http://localhost:4317/deep/draft');await draft.getByLabel('Draft').fill('unsaved work');
  await page.bringToFront();await page.reload();
  const jump=page.getByRole('button',{name:'Jump to the tracked Web tab for Redesign the dashboard',exact:true});
  await jump.waitFor();await jump.click();
  assert.equal(draft.url(),'http://localhost:4317/deep/draft');assert.equal(await draft.getByLabel('Draft').inputValue(),'unsaved work');
  assert.match(page.url(),/newtab|dashboard/);
  await page.bringToFront();
  // Explicit main and companion views share collapse/order preferences.
  await page.getByRole('button',{name:'Collapse app',exact:true}).click();
  const mainPage=await context.newPage();await mainPage.goto(`chrome-extension://${MAIN_ID}/dashboard.html`);
  await mainPage.getByRole('button',{name:'Expand app',exact:true}).waitFor();
  await mainPage.getByRole('button',{name:'Expand app',exact:true}).click();
  await page.bringToFront();await page.reload();
  await page.getByRole('button',{name:'Collapse app',exact:true}).waitFor();
  await mkdir('.test-output',{recursive:true});
  await page.screenshot({path:'.test-output/dashboard-wide.png',fullPage:true});
  for(const width of [1024,768,390,320]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`overflow at ${width}`);
  }
  await page.screenshot({path:'.test-output/dashboard-narrow.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  const before=context.pages().length;
  await page.getByRole('button',{name:'Open Web for Redesign the dashboard',exact:true}).click();
  await page.waitForURL('http://localhost:4317/');
  assert.equal(context.pages().length,before); // current fresh tab is consumed
  assert.equal(await draft.getByLabel('Draft').inputValue(),'unsaved work');
  // Toolbar modes survive worker changes and do not change the manifest override.
  let settings=await context.newPage();await settings.goto(`chrome-extension://${MAIN_ID}/settings.html`);
  await settings.getByText('New Tab add-on is enabled.',{exact:false}).waitFor();
  await settings.getByLabel('Full page',{exact:true}).check();
  await settings.getByText('Saved. Toolbar and shortcut open the full page.',{exact:true}).waitFor();
  const mainWorker=context.serviceWorkers().find(w=>w.url()===`chrome-extension://${MAIN_ID}/worker.js`);
  assert.equal(await mainWorker.evaluate(()=>chrome.action.getPopup({})), '');
  // Restoring the popup gives Both. No management permission is used by Gibbon.
  await settings.getByLabel('Compact popup',{exact:true}).check();
  await settings.getByText('Saved. Toolbar and shortcut open the compact popup.',{exact:true}).waitFor();
  assert.equal(await mainWorker.evaluate(()=>chrome.action.getPopup({})), `chrome-extension://${MAIN_ID}/popup.html`);
  await managerWorker.evaluate(id=>chrome.management.setEnabled(id,false),MAIN_ID);
  const unavailable=await context.newPage();await unavailable.goto('chrome://newtab/');
  await unavailable.locator('#offline').waitFor({state:'visible'});
  assert.match(await unavailable.locator('#offline-detail').textContent(),/Enable the main Gibbon extension/);
  await managerWorker.evaluate(id=>chrome.management.setEnabled(id,true),MAIN_ID);
  await unavailable.getByRole('button',{name:'Try again',exact:true}).click();
  await unavailable.getByRole('heading',{name:'Fix document uploads',exact:true}).waitFor();
  await managerWorker.evaluate(id=>chrome.management.setEnabled(id,false),NEW_TAB_ID);
  settings=await context.newPage();await settings.goto(`chrome-extension://${MAIN_ID}/settings.html`);await settings.getByText('New Tab add-on is not connected.',{exact:false}).waitFor();
  const restored=await context.newPage();await restored.goto('chrome://newtab/');
  await restored.getByRole('heading',{name:'My existing New Tab'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('Passed: main preserves existing New Tab; optional companion claims it; real cross-extension dispatch, current-tab open, tracked draft focus, shared preferences, responsive layouts, toolbar modes, and provider restored on disable.');
} finally {await context?.close();await fixture.cleanup();await rm(temporary,{recursive:true,force:true});}
