import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const files = ['background.js', 'tracking.js', 'sudoku.js', 'content.js', 'popup.html', 'popup.css', 'popup.js'];

// Every file path a manifest points at, so a package can be checked for gaps.
export function manifestFiles(manifest) {
  // action.default_icon may be a single path or a size → path map.
  const actionIcon = manifest.action?.default_icon;
  const paths = new Set([
    ...Object.values(manifest.icons ?? {}),
    ...(typeof actionIcon === 'string' ? [actionIcon] : Object.values(actionIcon ?? {})),
    manifest.action?.default_popup,
    manifest.background?.service_worker,
    ...(manifest.background?.scripts ?? []),
    ...(manifest.content_scripts ?? []).flatMap((script) => [...(script.js ?? []), ...(script.css ?? [])]),
  ]);
  paths.delete(undefined);
  return [...paths];
}

async function missingFiles(target, manifest) {
  const missing = [];
  for (const path of manifestFiles(manifest)) {
    try { await access(new URL(path, target)); } catch { missing.push(path); }
  }
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const browser of ['firefox', 'chromium']) {
    const target = new URL(`../dist/${browser}/`, import.meta.url);
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    for (const file of files) await cp(new URL(`../${file}`, import.meta.url), new URL(file, target));
    await cp(new URL('../icons/', import.meta.url), new URL('icons/', target), { recursive: true });
    const source = browser === 'firefox' ? 'manifest.json' : 'manifest.chromium.json';
    const manifestText = await readFile(new URL(`../${source}`, import.meta.url), 'utf8');
    await writeFile(new URL('manifest.json', target), manifestText);
    const missing = await missingFiles(target, JSON.parse(manifestText));
    if (missing.length) {
      console.error(`dist/${browser} is missing files its manifest references: ${missing.join(', ')}`);
      process.exit(1);
    }
    console.log(`Packaged dist/${browser}`);
  }
}
