import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const stateDir = () => resolve(process.env.GIBBON_HOME ?? join(homedir(), '.local', 'share', 'gibbon'));
export const socketPath = () => join(tmpdir(), `gibbon-${process.getuid?.() ?? 'user'}-${createHash('sha256').update(stateDir()).digest('hex').slice(0, 12)}`, 'daemon.sock');
export const nativeManifestDir = (home = homedir()) => process.platform === 'darwin' ? join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts') : join(home, '.config/google-chrome/NativeMessagingHosts');
