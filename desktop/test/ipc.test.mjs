import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// These modules only need two objects from Electron, which exist here as plain records.
const handlers = globalThis.shinbotTestHandlers = {};
const electron = `export const ipcMain = { on: (name, run) => { shinbotTestHandlers[name] = run; }, handle: (name, run) => { shinbotTestHandlers[name] = run; } }; export const protocol = {};`;
registerHooks({ resolve: (name, context, next) => name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context) });
const { registerIpc } = await import('../src/ipc.js');

const SERVER = 'http://127.0.0.1:4000';
let server = SERVER;
registerIpc({ serverOrigin: () => server, info: () => ({ version: '1' }), shared: { openLogs: () => 'opened', add: (a, b) => a + b }, pages: { 'page:retry': () => 'retried' } });
const from = (origin, parent = null) => ({ senderFrame: origin && { origin, parent } });
const info = sender => { const event = { ...sender }; handlers['shinbot:info'](event); return event.returnValue; };

test('the connected server and the own pages are answered', () => {
  assert.equal(handlers['shinbot:openLogs'](from(SERVER)), 'opened');
  assert.equal(handlers['shinbot:add'](from('shinbot-app://local'), 1, 2), 3);
  assert.equal(handlers['shinbot:page:retry'](from('shinbot-app://local')), 'retried');
  assert.deepEqual(info(from(SERVER)), { version: '1', page: false });
  assert.deepEqual(info(from('shinbot-app://local')), { version: '1', page: true });
});

test('every other sender is refused', () => {
  const strangers = [from('http://127.0.0.1:4001'), from('http://localhost:4000'), from('https://127.0.0.1:4000'), from('null'), from('shinbot-app://other'), from(null), from(SERVER, {}), from('shinbot-app://local', {})];
  for (const sender of strangers) {
    assert.throws(() => handlers['shinbot:openLogs'](sender), /may not use/);
    assert.throws(() => handlers['shinbot:page:retry'](sender), /may not use/);
    assert.equal(info(sender), null);
  }
  assert.throws(() => handlers['shinbot:page:retry'](from(SERVER)), /may not use/); // Restoring backups is not for the server's page.
  server = null; // Between servers nobody but the own pages is trusted.
  assert.throws(() => handlers['shinbot:openLogs'](from(SERVER)), /may not use/);
  assert.throws(() => handlers['shinbot:openLogs'](from('null')), /may not use/);
  server = SERVER;
});
