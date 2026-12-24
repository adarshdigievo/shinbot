import test from 'node:test';
import assert from 'node:assert/strict';
import {browserAvailability} from '../src/shinbot/web/browser-settings.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('the app says that it fetches a browser and notices when it is there', async context => {
  context.mock.timers.enable({apis:['setTimeout']});
  const container = {innerHTML:'', isConnected:true};
  globalThis.document = {querySelector:() => container};
  context.after(() => {delete globalThis.document;});
  let ready = false, asked = 0;
  const api = async () => {asked++;return {backends:[{id:'chromium', name:'Chromium', ready}]};};
  await browserAvailability(api, String, () => container.isConnected, true);
  assert.match(container.innerHTML, /Getting ready/);
  assert.match(container.innerHTML, /downloads Chromium/);
  ready = true;
  context.mock.timers.tick(5000);await settle();
  assert.match(container.innerHTML, /Ready</);
  context.mock.timers.tick(60000);await settle();
  assert.equal(asked, 2); // Nothing left to wait for.
});

test('the app stops looking when the owner leaves Settings', async context => {
  context.mock.timers.enable({apis:['setTimeout']});
  const container = {innerHTML:'', isConnected:true};
  globalThis.document = {querySelector:() => container};
  context.after(() => {delete globalThis.document;});
  let asked = 0, open = true;
  await browserAvailability(async () => {asked++;return {backends:[{id:'chromium', name:'Chromium', ready:false}]};}, String, () => open, true);
  open = false;
  context.mock.timers.tick(60000);await settle();
  assert.equal(asked, 1);
});
