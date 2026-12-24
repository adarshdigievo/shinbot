import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Settings, serverOrigin } from '../src/config.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-settings-')), 'settings.json');

test('settings survive a restart and keep the keys a change does not mention', () => {
  const target = file();
  const settings = new Settings(target, { mode: 'ask', channel: 'preview' });
  assert.deepEqual(settings.get('updates'), { mode: 'ask', channel: 'preview', checkedAt: null });
  settings.set('updates', { mode: 'off' });
  settings.set('ports', { control: 40000 });
  settings.set('backend', { good: { id: 'a', version: '1' } });
  const again = new Settings(target, { mode: 'ask', channel: 'stable' });
  assert.deepEqual(again.get('updates'), { mode: 'off', channel: 'preview', checkedAt: null });
  assert.deepEqual(again.get('ports'), { control: 40000 });
  assert.deepEqual(again.get('backend'), { good: { id: 'a', version: '1' }, pending: null });
});

test('a damaged settings file falls back to defaults', () => {
  for (const content of ['{', '[]', 'null', '{"updates":7,"closeToTray":"yes","ports":{"control":1,"runtime":"x"},"server":"javascript:alert(1)","unknown":1}', '{"updates":{"mode":"sometimes","channel":"nightly"}}']) {
    const target = file();
    fs.writeFileSync(target, content);
    const settings = new Settings(target, {});
    assert.deepEqual(settings.get('updates'), { mode: 'automatic', channel: 'stable', checkedAt: null });
    assert.equal(settings.get('closeToTray'), false);
    assert.equal(settings.get('server'), null);
    assert.deepEqual(settings.get('ports'), {});
    assert.equal(settings.get('unknown'), undefined);
  }
});

test('server addresses become an exact origin', () => {
  for (const [typed, origin] of [
    ['https://bot.example.com/some/page?x=1', 'https://bot.example.com'],
    ['bot.example.com', 'https://bot.example.com'],
    ['localhost:8765', 'http://localhost:8765'],
    ['http://192.168.1.20:8765/', 'http://192.168.1.20:8765'],
    ['100.101.102.103:8765', 'http://100.101.102.103:8765'],
    ['nas:8765', 'http://nas:8765'],
    ['home.lan', 'http://home.lan'],
    ['  HTTPS://Bot.Example.com:443 ', 'https://bot.example.com'],
  ]) assert.equal(serverOrigin(typed), origin, typed);
});

test('unsafe server addresses are refused', () => {
  for (const typed of ['', '   ', 'ftp://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'https://user:secret@example.com', 'http://bot.example.com', 'http://8.8.8.8', 'http://172.32.0.1', 'https://']) {
    assert.throws(() => serverOrigin(typed), Error, typed);
  }
});
