import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Identity } from './types.js';
export type WorktreeState = 'present' | 'missing' | 'replaced' | 'unavailable';
export function worktreeState(e: Identity, inspect = statSync): WorktreeState {
  try {
    const dir = inspect(e.gitDir), wt = inspect(e.worktreePath);
    inspect(e.projectKey);
    if (!wt.isDirectory() || !dir.isDirectory()) return 'missing';
    const key = createHash('sha256').update([e.projectKey,e.gitDir,dir.dev,dir.ino,dir.birthtimeMs,e.worktreePath,wt.ino,wt.birthtimeMs].join('|')).digest('hex');
    return key === e.identityKey ? 'present' : 'replaced';
  } catch(error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unavailable';
  }
}
