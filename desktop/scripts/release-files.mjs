// Checks the collected files of a release and prints them in three lines, in the order to upload:
// installers, then Sparkle feeds, then the files that electron-updater reads. An app looks at a
// release only when its update file is there, so that must come after the installer it names.
//
//   node scripts/release-files.mjs <folder> <version>
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UPDATE_FILES = ['latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest-linux-arm64.yml'];
const KINDS = [/-x64\.exe$/, /-arm64\.dmg$/, /-arm64\.zip$/, /-x86_64\.AppImage$/, /-arm64\.AppImage$/, /-amd64\.deb$/, /-arm64\.deb$/, /-x86_64\.rpm$/, /-aarch64\.rpm$/];

export function releaseFiles(folder, version) {
  const names = fs.readdirSync(folder).sort();
  for (const name of names) {
    // GitHub renames files with other characters, and the update files would then point nowhere.
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Unexpected file name: ${name}`);
  }
  const metadata = names.filter(name => /\.(yml|xml)$/.test(name));
  const installers = names.filter(name => !metadata.includes(name));
  for (const kind of KINDS) if (!installers.some(name => kind.test(name))) throw new Error(`No installer matches ${kind.source}.`);
  for (const name of installers) if (!name.startsWith(`ShinBot-${version}-`)) throw new Error(`${name} is not from version ${version}.`);
  for (const name of UPDATE_FILES) {
    if (!metadata.includes(name)) throw new Error(`${name} is missing.`);
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    if (text.match(/^version: (.+)$/m)?.[1] !== version) throw new Error(`${name} is not from version ${version}.`);
    const entries = [...text.matchAll(/^ {2}- url: (.+)\n {4}sha512: (.+)\n(?: {4}size: (\d+)\n)?/gm)];
    if (!entries.length) throw new Error(`${name} lists no files.`);
    for (const [, file, sha512, size] of entries) {
      const content = installers.includes(file) && fs.readFileSync(path.join(folder, file));
      if (!content) throw new Error(`${name} names ${file}, which is missing.`);
      if (createHash('sha512').update(content).digest('base64') !== sha512 || size && Number(size) !== content.length) throw new Error(`${file} does not match ${name}.`);
    }
  }
  const feeds = metadata.filter(name => /^appcast-\w+\.xml$/.test(name));
  const unknown = metadata.filter(name => !feeds.includes(name) && !UPDATE_FILES.includes(name));
  if (unknown.length) throw new Error(`Unexpected file: ${unknown}`);
  return [installers, feeds, UPDATE_FILES];
}

if (process.argv[1] === import.meta.filename) {
  for (const group of releaseFiles(process.argv[2], process.argv[3])) console.log(group.join(' '));
}
