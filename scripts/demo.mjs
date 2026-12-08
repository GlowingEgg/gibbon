import { worktrees, startPreview } from './fixture.mjs';
import { call } from '../dist/transport.js';
const fixture = await worktrees('gibbon-demo-');
const previews = [];
async function stop() {
  for (const preview of previews) {
    await preview.stop();
    if(preview.service) await call('stop_service',{serviceId:preview.service.id,generationId:preview.service.generationId}).catch(()=>{});
  }
  await fixture.cleanup();
}
try {
  for (const [cwd,name,harness] of [[fixture.main,'Redesign the dashboard','claude'],[fixture.other,'Fix document uploads','codex']]) {
    const registration = await call('register_environment',{cwd,suggestedName:name,harness,registrationKey:`demo-${cwd}`});
    const preview = await startPreview(cwd,name,registration.environment.id);
    previews.push(preview);
    const {service} = await call('register_service',{environmentId:registration.environment.id,url:preview.url,ownerPid:preview.pid});
    preview.service=service;
    console.log(`${name}\n  ${preview.url}\n  Agent binding: ${registration.binding.id}\n  Worktree: ${cwd}\n`);
  }
  console.log('Open Gibbon in Chrome. Pick either preview, rename it, then read the agent inbox:\n\n  ./bin/gibbon events list --binding BINDING_ABOVE --json\n\nPress Ctrl+C to stop only these two demo servers.');
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
} catch(e) { console.error(e.message); process.exitCode=1; }
finally { await stop(); }
