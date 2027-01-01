import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const versionFiles = ['manifest.json', 'manifest.chromium.json', 'package.json'];

// Files whose version differs from the tag. The stores reject a version they
// already have, so a tag that doesn't match the manifests must stop the release.
export function versionMismatches(tag, versions) {
  const expected = tag.replace(/^v/, '');
  return Object.entries(versions)
    .filter(([, version]) => version !== expected)
    .map(([file, version]) => `${file} has version ${version}, tag ${tag} expects ${expected}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.argv[2];
  if (!tag) {
    console.error('Usage: node scripts/check-version.mjs <tag>');
    process.exit(1);
  }
  const versions = {};
  for (const file of versionFiles) {
    versions[file] = JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).version;
  }
  const problems = versionMismatches(tag, versions);
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`All versions match ${tag}`);
}
