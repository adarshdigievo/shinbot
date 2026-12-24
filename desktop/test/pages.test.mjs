import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({ resolve: (name, context, next) => name === 'electron' ? { url: 'data:text/javascript,export const protocol = {};', shortCircuit: true } : next(name, context) });
const { pageUrl, servePages } = await import('../src/pages.js');
let serve;
servePages({ protocol: { handle: (scheme, handler) => { serve = handler; } } });

test('serves every page of the app and nothing else', async () => {
  for (const file of fs.readdirSync(new URL('../src/pages/', import.meta.url))) {
    assert.equal((await serve({ url: `shinbot-app://local/${file}` })).status, 200, file);
  }
  assert.match(await (await serve({ url: pageUrl('move') })).text(), /Move ShinBot to Applications\?/);
  for (const url of ['shinbot-app://local/main.js', 'shinbot-app://local/%2e%2e/main.js', 'shinbot-app://other/move.html']) {
    assert.equal((await serve({ url })).status, 404, url);
  }
});
