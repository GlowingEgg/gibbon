import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { extensionId } from '../dist/native.js';
await mkdir('dist/extension', { recursive: true });
await cp('extension', 'dist/extension', { recursive: true });
const build = JSON.parse(await readFile('dist/build.json', 'utf8'));
await writeFile('dist/extension/build.js', `export const buildInfo = ${JSON.stringify(build)};\n`);
// Toolbar icons are checked-in raster sizes derived from the supplied glyph.
// Keep builds portable: copying assets does not require a system image editor.
console.log(`Chrome extension: dist/extension\nExtension ID: ${extensionId()}`);

// The optional package has no native/storage/tabs permissions. Its UI delegates
// to the main extension, keeping one registry, preference store and tab owner.
await mkdir('dist/extension-new-tab', { recursive: true });
await cp('extension-new-tab', 'dist/extension-new-tab', { recursive: true });
for (const file of ['dashboard.html','dashboard.css','popup.css','popup.js','model.js','client.js','identity.js','assets','icon16.png','icon48.png','icon128.png']) {
  await cp(`extension/${file}`, `dist/extension-new-tab/${file}`, { recursive: true });
}
console.log('Optional New Tab add-on: dist/extension-new-tab');
