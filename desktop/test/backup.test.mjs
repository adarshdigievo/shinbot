import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Backups, afterStart, beforeStart } from '../src/backup.js';
import { Settings } from '../src/config.js';

function setUp(freeSpace) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-backup-'));
  const data = path.join(root, 'data');
  const write = (name, text) => { const file = path.join(data, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const read = name => fs.readFileSync(path.join(data, name), 'utf8');
  write('control-data/shinbot.sqlite', 'old database');
  write('runtime-data/credentials.json', 'keys');
  write('browser-data/profile/Default/Cookies', 'cookies');
  write('browser-data/profile/Default/Cache/f_000001', 'cache');
  write('workspace/report.txt', 'mine');
  const settings = new Settings(path.join(root, 'settings.json'), {});
  return { root, data, write, read, settings, backups: new Backups({ data, backups: path.join(root, 'backups'), ...(freeSpace && { freeSpace }) }) };
}
const OLD = { id: 'old', version: '1.0.0' }, NEW = { id: 'new', version: '1.1.0' };

test('a new backend gets a copy of the data first, once', async () => {
  const { settings, backups, root } = setUp();
  assert.equal(await beforeStart({ settings, backups, current: OLD }), null); // First installation.
  afterStart({ settings, current: OLD });
  assert.equal(await beforeStart({ settings, backups, current: OLD }), null); // Same version again.
  const offer = await beforeStart({ settings, backups, current: NEW });
  assert.equal(offer.from, '1.0.0');
  const copy = path.join(root, 'backups', offer.backup);
  assert.equal(fs.readFileSync(path.join(copy, 'control-data/shinbot.sqlite'), 'utf8'), 'old database');
  assert.ok(fs.existsSync(path.join(copy, 'browser-data/profile/Default/Cookies')));
  assert.ok(!fs.existsSync(path.join(copy, 'browser-data/profile/Default/Cache')));
  assert.ok(!fs.existsSync(path.join(copy, 'workspace')));
  // The start failed and is tried again: the same copy is offered, not one of half-converted data.
  assert.deepEqual(await beforeStart({ settings, backups, current: NEW }), offer);
  assert.equal((await backups.list()).length, 1);
  afterStart({ settings, current: NEW });
  assert.deepEqual(settings.get('backend'), { good: NEW, pending: null });
});

test('restoring brings the data back and leaves the workspace alone', async () => {
  const { settings, backups, write, read, data } = setUp();
  afterStart({ settings, current: OLD });
  const offer = await beforeStart({ settings, backups, current: NEW });
  write('control-data/shinbot.sqlite', 'converted');
  write('control-data/new-file', 'x');
  write('workspace/report.txt', 'edited since');
  fs.chmodSync(write('computer-data/plugins/read-only', 'x'), 0o444);
  await backups.restore(offer.backup);
  assert.equal(read('control-data/shinbot.sqlite'), 'old database');
  assert.ok(!fs.existsSync(path.join(data, 'control-data/new-file')));
  assert.ok(!fs.existsSync(path.join(data, 'computer-data')));
  assert.ok(!fs.existsSync(path.join(data, '.replaced')));
  assert.equal(read('workspace/report.txt'), 'edited since');
  await assert.rejects(backups.restore('../data'), /no longer available/);
});

test('a restore that fails puts the current data back', async () => {
  const { backups, read, write } = setUp();
  const name = await backups.create('1.0.0');
  write('control-data/shinbot.sqlite', 'converted');
  fs.rmSync(path.join(backups.backups, name, 'runtime-data'), { recursive: true });
  fs.writeFileSync(path.join(backups.backups, name, 'runtime-data'), 'not a folder');
  const { cp } = fs.promises;
  fs.promises.cp = async (from, ...rest) => { if (from.endsWith('runtime-data')) throw new Error('disk error'); return cp(from, ...rest); };
  try { await assert.rejects(backups.restore(name), /disk error/); } finally { fs.promises.cp = cp; }
  assert.equal(read('control-data/shinbot.sqlite'), 'converted');
  assert.equal(read('runtime-data/credentials.json'), 'keys');
});

test('keeps the three newest copies', async () => {
  const { backups } = setUp();
  const names = [];
  for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) { names.push(await backups.create(version)); await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.deepEqual((await backups.list()).map(backup => backup.name), names.slice(1).reverse());
});

test('a full disk stops the update before anything is written', async () => {
  const { settings, backups } = setUp(async () => 1000);
  afterStart({ settings, current: OLD });
  await assert.rejects(beforeStart({ settings, backups, current: NEW }), /not enough free disk space/);
  assert.ok(!fs.existsSync(backups.backups));
  assert.deepEqual(settings.get('backend').good, OLD);
});
