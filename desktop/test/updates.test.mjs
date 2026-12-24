import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Settings } from '../src/config.js';
import { NOT_YET, chooseDriver, electronUpdater, packageType, sparkle } from '../src/update-drivers.js';
import { Updates } from '../src/updates.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

function create({ mode = 'automatic', channel = 'preview', release = { version: '0.1.0-alpha.3', notes: 'New.' }, driver = {}, ...rest } = {}) {
  const settings = new Settings(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-updates-')), 's.json'), { mode, channel });
  const calls = { downloads: [], restarts: 0, discarded: 0, opened: [], channels: [] };
  const context = {
    calls, settings, release,
    updates: new Updates({
      version: '0.1.0-alpha.2', settings,
      driver: driver && {
        kind: 'install',
        async download(found, progress) { calls.downloads.push(found.version); progress(41.6); },
        discard() { calls.discarded++; },
        open(found) { calls.opened.push(found.version); },
        ...driver,
      },
      findRelease: async asked => { calls.channels.push(asked); if (context.release instanceof Error) throw context.release; return context.release; },
      restart: async () => { calls.restarts++; },
      ...rest,
    }),
  };
  context.states = [];
  context.updates.on('change', state => context.states.push(state));
  return context;
}

test('automatic downloads in the background, installs on quit and never restarts by itself', async () => {
  const { updates, calls, states } = create();
  await updates.check();
  await settle();
  assert.deepEqual([...new Set(states.map(state => state.status))], ['checking', 'available', 'downloading', 'ready']);
  assert.ok(states.some(state => state.percent === 42));
  assert.equal(calls.restarts, 0);
  assert.equal(await updates.installsOnQuit(), true);
  const { checkedAt, ...state } = updates.state;
  assert.deepEqual(state, { mode: 'automatic', channel: 'preview', status: 'ready', current: '0.1.0-alpha.2', available: '0.1.0-alpha.3', percent: 100, notes: 'New.', error: null, waiting: false, manual: false });
  assert.ok(Date.now() - checkedAt < 5000);
  await updates.install();
  assert.equal(calls.restarts, 1);
});

test('ask downloads only after a click, then installs on the next quit', async () => {
  const { updates, calls } = create({ mode: 'ask' });
  await updates.check();
  await settle();
  assert.equal(updates.state.status, 'available');
  assert.deepEqual(calls.downloads, []);
  assert.equal(await updates.installsOnQuit(), false);
  await updates.install();
  await settle();
  assert.equal(updates.state.status, 'ready');
  assert.equal(calls.restarts, 0); // The click was for the download.
  assert.equal(await updates.installsOnQuit(), true);
  await updates.install();
  assert.equal(calls.restarts, 1);
});

test('off checks only by hand', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { updates, calls } = create({ mode: 'off' });
  updates.start({ first: 10, interval: 100 });
  context.mock.timers.tick(10_000);
  assert.deepEqual(calls.channels, []);
  updates.setMode('ask');
  context.mock.timers.tick(10);
  assert.equal(calls.channels.length, 1);
  updates.setMode('off');
  await updates.check();
  assert.equal(updates.state.status, 'available');
  assert.deepEqual(calls.downloads, []);
  updates.close();
});

test('turning updates off keeps a downloaded one from installing on quit', async () => {
  const { updates } = create();
  await updates.check();
  await settle();
  updates.setMode('off');
  assert.equal(await updates.installsOnQuit(), false);
  updates.setMode('automatic');
  assert.equal(await updates.installsOnQuit(), true);
});

test('a working bot blocks the restart until it is done', async () => {
  const { updates, calls } = create();
  await updates.check();
  await settle();
  updates.setBusy(true);
  await updates.install();
  assert.equal(calls.restarts, 0);
  assert.deepEqual([updates.state.status, updates.state.waiting], ['ready', true]);
  updates.setBusy(true);
  await settle();
  assert.equal(calls.restarts, 0);
  updates.setBusy(false);
  await settle();
  assert.equal(calls.restarts, 1);
  updates.setBusy(false);
  await settle();
  assert.equal(calls.restarts, 1);
});

test('finishing work does not restart when nobody asked for it', async () => {
  const { updates, calls } = create();
  await updates.check();
  await settle();
  updates.setBusy(true);
  updates.setBusy(false);
  await settle();
  assert.equal(calls.restarts, 0);
});

test('a bot that starts while the disk is measured also blocks the restart', async () => {
  let measured;
  const context = create({ checkSpace: () => new Promise(resolve => { measured = resolve; }) });
  await context.updates.check();
  await settle();
  const installing = context.updates.install();
  context.updates.setBusy(true);
  measured();
  await installing;
  assert.equal(context.calls.restarts, 0);
  assert.equal(context.updates.state.waiting, true);
});

test('too little disk space is explained and nothing is installed', async () => {
  const { updates, calls } = create({ checkSpace: async () => { throw new Error('There is not enough free disk space.'); } });
  await updates.check();
  await settle();
  await updates.install();
  assert.equal(calls.restarts, 0);
  assert.deepEqual([updates.state.status, updates.state.error], ['ready', 'There is not enough free disk space.']);
  assert.equal(await updates.installsOnQuit(), false);
});

test('no release, a missing update file, a failed check and a failed download', async () => {
  const none = create({ release: null });
  assert.equal((await none.updates.check()).status, 'current');

  const early = create({ driver: { download: async () => { throw Object.assign(new Error('404'), { code: NOT_YET }); } } });
  await early.updates.check();
  await settle();
  assert.deepEqual([early.updates.state.status, early.updates.state.error, early.updates.state.available], ['current', null, null]);

  const offline = create({ release: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) });
  const state = await offline.updates.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /Could not reach GitHub/);

  let attempts = 0;
  const broken = create({ driver: { download: async () => { if (!attempts++) throw new Error('sha512 checksum mismatch, expected x'); } } });
  await broken.updates.check();
  await settle();
  assert.match(broken.updates.state.error, /could not be verified/);
  assert.equal(await broken.updates.installsOnQuit(), false);
  await broken.updates.install(); // The button tries again.
  await settle();
  assert.equal(broken.updates.state.status, 'ready');
});

test('a ready update survives a failed check and gives way to a newer release', async () => {
  const context = create();
  const { updates, calls } = context;
  await updates.check();
  await settle();
  context.release = new Error('fetch failed');
  await updates.check();
  assert.equal(updates.state.status, 'ready');
  context.release = { version: '0.1.0-alpha.4' };
  await updates.check();
  await settle();
  assert.deepEqual(calls.downloads, ['0.1.0-alpha.3', '0.1.0-alpha.4']);
  assert.equal(updates.state.available, '0.1.0-alpha.4');
});

test('leaving the preview channel drops a downloaded preview', async () => {
  const context = create();
  const { updates, calls } = context;
  await updates.check();
  await settle();
  context.release = null;
  const state = await updates.setChannel('stable');
  assert.deepEqual([state.channel, state.status, state.available], ['stable', 'current', null]);
  assert.equal(calls.discarded, 1);
  assert.deepEqual(calls.channels, ['preview', 'stable']);
  assert.equal(await updates.installsOnQuit(), false);
});

test('a download that finishes after the channel changed is not offered', async () => {
  let finish;
  const context = create({ driver: { download: () => new Promise(resolve => { finish = resolve; }) } });
  await context.updates.check();
  assert.equal(context.updates.state.status, 'downloading');
  context.release = null;
  await context.updates.setChannel('stable');
  finish();
  await settle();
  assert.equal(context.updates.state.status, 'current');
});

test('a copy that can only link opens the page and never downloads', async () => {
  const { updates, calls } = create({ driver: { kind: 'link', download: undefined } });
  await updates.check();
  assert.deepEqual([updates.state.status, updates.state.manual], ['available', true]);
  await updates.install();
  assert.deepEqual(calls.opened, ['0.1.0-alpha.3']);
  assert.equal(await updates.installsOnQuit(), false);

  const unsupported = create({ driver: null });
  assert.equal((await unsupported.updates.check()).status, 'unsupported');
  await unsupported.updates.install();
});

test('unknown settings are refused', async () => {
  const { updates } = create();
  assert.throws(() => updates.setMode('always'), /Unknown/);
  await assert.rejects(updates.setChannel('nightly'), /Unknown/);
});

// ---- Drivers

test('Sparkle: feed, progress, readiness and both ways to install', async () => {
  const calls = [];
  let handler;
  const bridge = Object.fromEntries(['init', 'checkForUpdates', 'installUpdateNow', 'installUpdateOnQuit', 'discardDownloadedUpdate', 'setAutomaticChecks'].map(name => [name, value => { calls.push([name, value]); return true; }]));
  bridge.setEventHandler = value => { handler = value; };
  const driver = sparkle(bridge, () => {}, () => {});
  assert.equal(driver.accepts({ appcast: null }), false);
  const percents = [];
  const download = driver.download({ appcast: 'https://feed' }, value => percents.push(value));
  assert.deepEqual(calls, [['init', { appcastUrl: 'https://feed' }], ['setAutomaticChecks', false], ['checkForUpdates', undefined]]);
  handler({ type: 'update-available', version: '2' });
  handler({ type: 'download-progress', phase: 'download', percent: 50 });
  handler({ type: 'download-progress', phase: 'apply', percent: 10 });
  handler({ type: 'update-downloaded' });
  await download;
  assert.deepEqual(percents, [50, 100]);
  driver.install({ restart: true });
  driver.install({ restart: false });
  assert.deepEqual(calls.slice(-2).map(call => call[0]), ['installUpdateNow', 'installUpdateOnQuit']);
  const refused = driver.download({ appcast: 'https://feed' }, () => {});
  handler({ type: 'error', message: 'The update is improperly signed' });
  await assert.rejects(refused, /improperly signed/);
});

test('a macOS release without a feed is offered as a link, even when Sparkle works', async () => {
  const context = create({ release: { version: '0.2.0', appcast: null }, driver: { accepts: release => Boolean(release.appcast) } });
  await context.updates.check();
  assert.deepEqual([context.updates.state.status, context.updates.state.manual, context.calls.downloads.length], ['available', true, 0]);
  await context.updates.install();
  assert.deepEqual(context.calls.opened, ['0.2.0']);
});

test('without the Sparkle bridge macOS falls back to a link', () => {
  const logs = [];
  const make = sparkleKey => chooseDriver({ packaged: true, platform: 'darwin', resources: os.tmpdir(), sparkleKey, openLink: () => {}, log: line => logs.push(line) });
  assert.equal(make('').kind, 'link');
  assert.equal(logs.length, 0);
  assert.equal(make('key').kind, 'link');
  assert.match(logs[0], /Sparkle is not available/);
  assert.equal(chooseDriver({ packaged: false, platform: 'darwin' }), null);
  assert.equal(chooseDriver({ packaged: true, platform: 'linux', packageType: null }), null);
});

test('electron-updater: this release only, and a failed install is reported', async () => {
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL(feed) { this.feed = feed; },
    checkForUpdates: async () => ({ updateInfo: { version: '2.0.0' }, isUpdateAvailable: true }),
    async downloadUpdate() { this.emit('download-progress', { percent: 12 }); },
    quitAndInstall() { this.emit('error', new Error('no installer')); },
  });
  const driver = electronUpdater(updater, () => {});
  assert.deepEqual([updater.autoDownload, updater.autoInstallOnAppQuit, updater.allowDowngrade], [false, false, false]);
  const percents = [];
  await driver.download({ version: '2.0.0', base: 'https://files/v2.0.0/' }, value => percents.push(value));
  assert.equal(updater.feed.url, 'https://files/v2.0.0/');
  assert.deepEqual(percents, [12]);
  await assert.rejects(driver.download({ version: '3.0.0', base: 'x' }, () => {}), /does not match/);
  assert.throws(() => driver.install({ restart: true }), /no installer/);
});

test('an unpacked folder is not treated as an installation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-type-'));
  const windows = () => packageType({ platform: 'win32', resources: root, executable: path.join(root, 'ShinBot.exe') });
  assert.equal(windows(), null);
  fs.writeFileSync(path.join(root, 'Uninstall ShinBot.exe'), '');
  assert.equal(windows(), 'nsis');
  const linux = env => packageType({ platform: 'linux', resources: root, executable: '/x', env });
  assert.equal(linux({}), null);
  assert.equal(linux({ APPIMAGE: '/a.AppImage' }), 'appimage');
  fs.writeFileSync(path.join(root, 'package-type'), 'deb');
  assert.equal(linux({}), 'deb');
});

test('an answer counts for one version only', async () => {
  const context = create({ mode: 'ask' });
  const { updates, calls } = context;
  await updates.check();
  await updates.install();
  await settle();
  assert.equal(await updates.installsOnQuit(), true);
  updates.setBusy(true);
  await updates.install(); // Restart as soon as the bot has finished.
  assert.equal(updates.state.waiting, true);
  context.release = { version: '0.1.0-alpha.4' };
  await updates.check();
  await settle();
  assert.deepEqual([updates.state.status, updates.state.available, updates.state.waiting], ['available', '0.1.0-alpha.4', false]);
  assert.deepEqual(calls.downloads, ['0.1.0-alpha.3']);
  updates.setBusy(false);
  await settle();
  assert.equal(calls.restarts, 0);
  assert.equal(await updates.installsOnQuit(), false);
  // The same version still counts, for example after a download that failed.
  await updates.install();
  await settle();
  await updates.check();
  assert.equal(await updates.installsOnQuit(), true);
});
