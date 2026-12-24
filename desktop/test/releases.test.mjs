import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseRelease, fetchReleases } from '../src/releases.js';

const DOWNLOADS = 'https://github.com/adarshdigievo/shinbot/releases/download';
const release = (tag, names = ['latest.yml'], extra = {}) => ({ tag_name: tag, draft: false, prerelease: tag.includes('-'), body: `Notes for ${tag}`, assets: names.map(name => ({ name, browser_download_url: `${DOWNLOADS}/${tag}/${name}` })), ...extra });
const windows = version => ({ version, platform: 'win32', arch: 'x64' });
const pick = (list, version = '0.1.0-alpha.2', channel = 'preview') => chooseRelease(list, windows(version), channel, DOWNLOADS)?.version ?? null;

test('takes the highest version of the channel, whatever the order', () => {
  const list = [release('v0.1.0-alpha.3'), release('v0.2.0-alpha.1'), release('v0.1.0'), release('v0.1.0-rc.1'), release('v0.1.0-alpha.10')];
  assert.equal(pick(list), '0.2.0-alpha.1');
  assert.equal(pick(list, '0.1.0-alpha.2', 'stable'), '0.1.0');
  assert.equal(pick(list.slice(3)), '0.1.0-rc.1');
  assert.equal(pick([release('v0.1.0-alpha.3'), release('v0.1.0-alpha.10')]), '0.1.0-alpha.10');
  assert.equal(pick([release('v0.1.0')], '0.1.0-rc.1'), '0.1.0');
});

test('never offers the same version, an older one, a draft or an unknown tag', () => {
  assert.equal(pick([release('v0.1.0-alpha.2'), release('v0.1.0-alpha.1'), release('v0.1.0a3'), release('nightly'), release('0.9.0'), release('v0.9.0', ['latest.yml'], { draft: true }), null, {}]), null);
  assert.equal(pick([release('v0.1.0-alpha.9')], '0.1.0', 'preview'), null);
  assert.equal(pick([release('v0.3.0', ['latest.yml'], { prerelease: true })], '0.1.0', 'stable'), null);
  assert.throws(() => pick({ message: 'Not Found' }), /not valid/);
});

test('waits for the update file and uses the previous complete release meanwhile', () => {
  assert.equal(pick([release('v0.1.0-alpha.4', ['ShinBot-0.1.0-alpha.4-x64.exe']), release('v0.1.0-alpha.3')]), '0.1.0-alpha.3');
  assert.equal(pick([release('v0.1.0-alpha.4', ['latest-linux.yml', 'latest-mac.yml'])]), null);
});

test('ignores files that are not served from this project', () => {
  const foreign = release('v0.9.0');
  foreign.assets[0].browser_download_url = 'https://example.com/latest.yml';
  assert.equal(pick([foreign]), null);
});

test('each platform reads its own file, and macOS its own feed per processor', () => {
  const list = [release('v0.2.0', ['latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest-linux-arm64.yml', 'appcast-arm64.xml'])];
  const choose = (platform, arch) => chooseRelease(list, { version: '0.1.0', platform, arch }, 'stable', DOWNLOADS);
  for (const [platform, arch] of [['win32', 'arm64'], ['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'x64']]) assert.equal(choose(platform, arch).version, '0.2.0');
  assert.equal(choose('darwin', 'arm64').appcast, `${DOWNLOADS}/v0.2.0/appcast-arm64.xml`);
  assert.equal(choose('darwin', 'x64').appcast, null);
  assert.deepEqual(choose('win32', 'x64'), { version: '0.2.0', base: `${DOWNLOADS}/v0.2.0/`, appcast: null, page: 'https://github.com/adarshdigievo/shinbot/releases/tag/v0.2.0', notes: 'Notes for v0.2.0' });
});

test('explains a refused request', async () => {
  await assert.rejects(fetchReleases('https://x', async () => new Response('', { status: 403 })), /limiting requests/);
  await assert.rejects(fetchReleases('https://x', async () => new Response('', { status: 500 })), /500/);
  assert.deepEqual(await fetchReleases('https://x', async url => Response.json([url])), ['https://x?per_page=50']);
});
