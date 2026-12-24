import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import config from '../electron-builder.config.mjs';
import { UPDATE_FILES, releaseFiles } from '../scripts/release-files.mjs';
import { appcast, bundleVersion, createKeys } from '../scripts/sparkle.mjs';

test('macOS version numbers rise with every release', () => {
  const versions = ['0.1.0-alpha.2', '0.1.0-alpha.10', '0.1.0-beta.1', '0.1.0-rc.1', '0.1.0', '0.1.1-alpha.1', '0.1.1', '0.2.0-alpha.1', '1.0.0'];
  const numbers = versions.map(version => bundleVersion(version).split('.').map(Number));
  assert.deepEqual(numbers[0], [0, 1, 1002]);
  for (let index = 1; index < numbers.length; index++) {
    const [a, b] = [numbers[index - 1], numbers[index]];
    const position = a.findIndex((part, at) => part !== b[at]);
    assert.ok(a[position] < b[position], `${versions[index - 1]} < ${versions[index]}`);
  }
  for (const version of ['0.1.0-nightly.1', '0.1.0-alpha', '0.1.0-alpha.1000', 'x']) assert.throws(() => bundleVersion(version));
  assert.match(config.mac.bundleVersion, /^\d+\.\d+\.\d+$/);
});

test('a feed carries a signature that Sparkle accepts', () => {
  const keys = createKeys();
  assert.deepEqual([Buffer.from(keys.private, 'base64').length, Buffer.from(keys.public, 'base64').length], [32, 32]);
  const archive = Buffer.from('the app');
  const options = { version: '0.1.0-alpha.3', archive, url: 'https://x/ShinBot.zip?a=1&b="2"', secret: keys.private + '\n', expected: keys.public };
  const feed = appcast(options);
  // Read the feed the way Sparkle does: the bare public key from Info.plist against the archive.
  const signature = Buffer.from(feed.match(/sparkle:edSignature="([^"]+)"/)[1], 'base64');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(keys.public, 'base64').toString('base64url') } });
  assert.ok(verify(null, archive, key, signature));
  assert.match(feed, /<sparkle:version>0\.1\.1003<\/sparkle:version>/);
  assert.match(feed, /<sparkle:shortVersionString>0\.1\.0-alpha\.3</);
  assert.match(feed, /length="7"/);
  assert.match(feed, /url="https:\/\/x\/ShinBot\.zip\?a=1&#38;b=&#34;2&#34;"/);
  assert.throws(() => appcast({ ...options, expected: createKeys().public }), /do not belong together/);
  assert.throws(() => appcast({ ...options, secret: '' }), /not a Sparkle key/);
});

// Matches Sparkle's own test vector format: RFC 8032, test 2.
test('keys are read as bare Ed25519 seeds', () => {
  const secret = Buffer.from('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', 'hex').toString('base64');
  const expected = Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', 'hex').toString('base64');
  const signature = Buffer.from('92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00', 'hex').toString('base64');
  assert.ok(appcast({ version: '1.0.0', archive: Buffer.from('72', 'hex'), url: 'x', secret, expected }).includes(signature));
});

function release(version = '1.0.0') {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-release-'));
  const write = (name, content) => fs.writeFileSync(path.join(folder, name), content);
  const names = ['x64.exe', 'x64.exe.blockmap', 'arm64.dmg', 'arm64.zip', 'x86_64.AppImage', 'arm64.AppImage', 'amd64.deb', 'arm64.deb', 'x86_64.rpm', 'aarch64.rpm'].map(name => `ShinBot-${version}-${name}`);
  for (const name of names) write(name, name);
  const describe = (...files) => `version: ${version}\nfiles:\n${files.map(file => `  - url: ${file}\n    sha512: ${createHash('sha512').update(file).digest('base64')}\n    size: ${file.length}\n`).join('')}path: ${files[0]}\nreleaseDate: '2026-12-23T00:00:00.000Z'\n`;
  write('latest.yml', describe(names[0]));
  write('latest-mac.yml', describe(names[3]));
  write('latest-linux.yml', describe(names[4], names[6], names[8]));
  write('latest-linux-arm64.yml', describe(names[5], names[7], names[9]));
  return { folder, write, names };
}

test('a complete release uploads its update files last', () => {
  const { folder, write, names } = release();
  assert.deepEqual(releaseFiles(folder, '1.0.0'), [names.toSorted(), [], UPDATE_FILES]);
  write('appcast-arm64.xml', '');
  assert.deepEqual(releaseFiles(folder, '1.0.0')[1], ['appcast-arm64.xml']);
});

test('an incomplete or mixed release is refused', () => {
  const refused = (change, message) => { const made = release(); change(made); assert.throws(() => releaseFiles(made.folder, '1.0.0'), message); };
  const remove = name => ({ folder }) => fs.rmSync(path.join(folder, name));
  refused(remove('latest-linux-arm64.yml'), /latest-linux-arm64.yml is missing/);
  refused(remove('ShinBot-1.0.0-arm64.dmg'), /No installer matches/);
  refused(({ write }) => write('ShinBot-1.0.0-x64.exe', 'changed'), /does not match latest.yml/);
  refused(({ write }) => write('ShinBot-0.9.0-x64.exe', ''), /not from version/);
  refused(({ write }) => write('ShinBot 1.0.0.exe', ''), /Unexpected file name/);
  refused(({ write }) => write('latest.yml', 'version: 0.9.0\n'), /not from version/);
  refused(({ write }) => write('builder-debug.yml', ''), /Unexpected file/);
  assert.throws(() => releaseFiles(release('1.0.1').folder, '1.0.0'), /not from version/);
});
