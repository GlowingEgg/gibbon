import { readFile, writeFile, mkdir, lstat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { extensionId } from './native.js';
import { stateDir, root, nativeManifestDir } from './paths.js';
import { Fault, HOST_NAME } from './protocol.js';
import { buildInfo } from './build.js';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
type Receipt = { version: 1; root: string; build?: typeof buildInfo; files: { path: string; hash: string }[] };
export async function installation(options: { home?: string; dryRun?: boolean; uninstall?: boolean } = {}) {
  const home = resolve(options.home ?? homedir());
  const state = options.home ? join(home, '.local/share/gibbon') : stateDir();
  const receiptPath = join(state, 'installation.json');
  let receipt: Receipt | undefined;
  try { receipt = JSON.parse(await readFile(receiptPath, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  if (options.uninstall) {
    if (!receipt) return { removed: [], message: 'No Gibbon installation receipt found.' };
    const removed: string[] = [], preserved: string[] = [];
    for (const file of receipt.files) {
      if (!existsSync(file.path)) continue;
      if (digest(await readFile(file.path, 'utf8')) !== file.hash) { preserved.push(file.path); continue; }
      if (!options.dryRun) await unlink(file.path);
      removed.push(file.path);
    }
    if (!options.dryRun && preserved.length === 0) await unlink(receiptPath);
    return { dryRun: !!options.dryRun, removed, preserved, message: 'Registry data and running preview servers are preserved.' };
  }
  const cli = join(state, 'bin/gibbon');
  const host = join(state, 'bin/native-host');
  const invoke = `#!/bin/sh\nexec ${quote(process.execPath)} --disable-warning=ExperimentalWarning ${quote(join(root, 'dist/cli.js'))}`;
  const skill = (await readFile(join(root, 'integrations/gibbon/SKILL.md'), 'utf8')).replaceAll('@GIBBON_CLI@', quote(cli));
  const reference = (await readFile(join(root, 'integrations/gibbon/references/commands.md'), 'utf8')).replaceAll('@GIBBON_CLI@', quote(cli));
  const files = [
    { path: cli, text: `${invoke} "$@"\n`, executable: true },
    { path: host, text: `${invoke} native-host "$@"\n`, executable: true },
    { path: join(nativeManifestDir(home), `${HOST_NAME}.json`), text: JSON.stringify({ name: HOST_NAME, description: 'Gibbon worktree preview bridge', path: host, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId()}/`] }, null, 2) + '\n' },
    ...['.agents/skills/gibbon', '.claude/skills/gibbon'].flatMap(dir => [
      { path: join(home, dir, 'SKILL.md'), text: skill },
      { path: join(home, dir, 'references/commands.md'), text: reference },
    ]),
  ];
  // Preflight everything before writing; never replace unrelated user configuration.
  for (const file of files) {
    if (!existsSync(file.path)) continue;
    const info = await lstat(file.path);
    const owned = receipt?.files.find(f => f.path === file.path);
    if (info.isSymbolicLink() || !owned || digest(await readFile(file.path, 'utf8')) !== owned.hash) throw new Fault('CONFLICT', `Refusing to overwrite an unowned or modified file: ${file.path}`);
  }
  if (!options.dryRun) {
    for (const file of files) {
      await mkdir(dirname(file.path), { recursive: true, mode: 0o700 });
      await writeFile(file.path, file.text, { mode: file.executable ? 0o700 : 0o600 });
    }
    await writeFile(receiptPath, JSON.stringify({ version: 1, root, build: buildInfo, files: files.map(f => ({ path: f.path, hash: digest(f.text) })) } satisfies Receipt, null, 2), { mode: 0o600 });
  }
  return { dryRun: !!options.dryRun, ...buildInfo, files: files.map(f => f.path), extensionId: extensionId(), extensionDirectory: join(root, 'dist/extension'), mcp: { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', join(root, 'dist/cli.js'), 'mcp'] }, message: options.dryRun ? 'These are the only files installation will write. No harness configuration is edited.' : 'Load or reload Gibbon at chrome://extensions. Restart agent sessions to discover the installed skill.' };
}
