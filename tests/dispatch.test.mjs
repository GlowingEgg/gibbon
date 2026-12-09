import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createDispatcher, trustedSender, applyToolbar } from '../extension/dispatch.js';
import { MAIN_ID, NEW_TAB_ID } from '../extension/identity.js';

const main={id:MAIN_ID,url:`chrome-extension://${MAIN_ID}/popup.html`};
const companion={id:NEW_TAB_ID,url:`chrome-extension://${NEW_TAB_ID}/dashboard.html`,frameId:0,tab:{id:8}};
function fixture() {
  const data={},calls=[],opened=[],popups=[];
  const api={runtime:{id:MAIN_ID,getURL:path=>`chrome-extension://${MAIN_ID}/${path}`},
    storage:{local:{get:async key=>({[key]:data[key]}),set:async v=>Object.assign(data,v)},session:{get:async key=>({[key]:data[key]}),set:async v=>Object.assign(data,v)}},
    action:{setPopup:async v=>popups.push(v)},
    tabs:{create:async v=>{opened.push(v);return {id:50,...v};},get:async()=>({id:8,url:companion.url}),update:async(id,v)=>({id,...v})}};
  const service={id:'web',generationId:'g1',url:'http://localhost:4317/',health:'reachable',verification:'verified'};
  const env={id:'env',services:[service]};
  const dispatch=createDispatcher(api,async(method,params)=>{calls.push({method,params});return {environments:[env],hasMore:false};});
  return {api,dispatch,data,calls,opened,popups,service,env};
}
test('only exact main pages and allowlisted top-level companion dashboard can dispatch',async()=>{
  const f=fixture();
  assert.equal(trustedSender(f.api,companion,true),true);
  for(const sender of [{...companion,id:'other'},{...companion,url:'https://example.com/dashboard.html'},{...companion,url:companion.url+'/bad'},{...companion,frameId:3},{...companion,tab:undefined}]) {
    await assert.rejects(f.dispatch({type:'snapshot'},sender,true),/Untrusted/);
  }
  await assert.rejects(f.dispatch({type:'snapshot'},{...main,url:`chrome-extension://${MAIN_ID}/content.js`}),/Untrusted/);
  assert.equal(f.calls.length,0);
  await assert.rejects(f.dispatch({type:'setToolbar',toolbar:'page'},companion,true),/Unknown/);
});
test('open resolves canonical service and ignores supplied URL/tab IDs, with generation/health guards',async()=>{
  const f=fixture();
  const message={type:'open',environmentId:'env',serviceId:'web',generationId:'g1',newTab:true,url:'https://evil.test',tabId:999};
  await f.dispatch(message,main);
  assert.deepEqual(f.opened,[{url:f.service.url,active:true}]);
  await assert.rejects(f.dispatch({...message,generationId:'old'},main),/server changed/);
  f.service.verification='stale';await assert.rejects(f.dispatch(message,main),/outdated/);
  f.service.verification='verified';f.service.startup={status:'failed'};await assert.rejects(f.dispatch(message,main),/did not start/);
  f.service.startup={status:'starting'};await assert.rejects(f.dispatch(message,main),/starting or stopping/);
  delete f.service.startup;f.env.removal={status:'stopping'};await assert.rejects(f.dispatch(message,main),/starting or stopping/);
});
test('toolbar choice persists without altering manifests and project preferences share main storage',async()=>{
  const f=fixture();await applyToolbar(f.api);assert.equal(f.popups.at(-1).popup,'popup.html');
  await f.dispatch({type:'setToolbar',toolbar:'page'},main);assert.equal(f.popups.at(-1).popup,'');
  await applyToolbar(f.api);assert.equal(f.popups.at(-1).popup,'');
  await f.dispatch({type:'setToolbar',toolbar:'popup'},main);assert.equal(f.popups.at(-1).popup,'popup.html');
  await assert.rejects(f.dispatch({type:'setToolbar',toolbar:'bad'},main),/Invalid/);
  const projectView={order:['project-a'],collapsed:['project-b']};
  await f.dispatch({type:'saveProjectView',projectView},companion,true);assert.deepEqual(f.data.projectView,projectView);
  await assert.rejects(f.dispatch({type:'saveProjectView',projectView:{order:['a'],collapsed:[{}]}},companion,true),/Invalid/);
});
test('only optional package declares New Tab, with exact paired identities and no extra permissions',async()=>{
  const main=JSON.parse(await readFile('extension/manifest.json'));
  const addon=JSON.parse(await readFile('extension-new-tab/manifest.json'));
  const id=m=>createHash('sha256').update(Buffer.from(m.key,'base64')).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
  assert.equal(id(main),MAIN_ID);assert.equal(id(addon),NEW_TAB_ID);
  assert.equal(main.chrome_url_overrides,undefined);assert.deepEqual(addon.chrome_url_overrides,{newtab:'dashboard.html'});
  assert.deepEqual(main.externally_connectable,{ids:[NEW_TAB_ID]});assert.deepEqual(addon.externally_connectable,{ids:[MAIN_ID]});
  assert.equal(addon.permissions,undefined);assert.equal(addon.host_permissions,undefined);
  assert.ok(!main.permissions.includes('management'));
});
