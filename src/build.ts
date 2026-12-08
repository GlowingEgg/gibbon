import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './paths.js';
// Capture once: an old daemon must not advertise a build file replaced on disk.
const info = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
let buildId = 'unbuilt';
try { buildId = JSON.parse(readFileSync(join(root, 'dist/build.json'), 'utf8')).buildId; } catch { /* Build creates this file. */ }
export const buildInfo = Object.freeze({ appVersion: info.version, buildId });
