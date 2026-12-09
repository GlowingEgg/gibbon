import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? files(`${dir}/${e.name}`) : `${dir}/${e.name}`))).flat();
}
const hash = createHash('sha256');
for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', ...await files('src'), ...await files('extension'), ...await files('extension-new-tab'), ...await files('integrations'), ...await files('scripts')].sort()) {
  hash.update(path).update('\0').update(await readFile(path)).update('\0');
}
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const build = { appVersion: version, buildId: hash.digest('hex').slice(0, 20) };
await mkdir('dist', { recursive: true });
await writeFile('dist/build.json', JSON.stringify(build) + '\n');
