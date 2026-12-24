// End-to-end test of a packaged app with its real backend.
//
//   SHINBOT_APP="dist/win-unpacked/ShinBot.exe" npm run test:app
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { App, networkAddress, pause, processes, processesIn, until, webRtcReaches, within } from './harness.mjs';

const executable = path.resolve(process.env.SHINBOT_APP ?? '');
const app = new App(executable, fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-app-')));
const networkLog = path.join(app.data, 'network.json');
const services = () => processesIn(app.folder).filter(({ command }) => /uvicorn|server\.js/.test(command));
const gone = () => until('every process ends', () => processesIn(app.folder).length === 0, 30_000);

// Electron adds this when an app that is not installed shows a notification.
const shortcut = path.join(process.env.APPDATA ?? '', 'Microsoft/Windows/Start Menu/Programs/ShinBot.lnk');
const installed = fs.existsSync(shortcut);

// A request like those of the page itself, as the signed-in owner.
const api = (method, route, body) => app.page.evaluate(async ([method, route, body]) => {
  const response = await fetch(route, { method, headers: { 'content-type': 'application/json', 'x-shinbot-csrf': '1' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
}, [method, route, body]);

// Nothing the test started may outlive it, also when it fails.
after(() => {
  if (process.env.CI && fs.existsSync(path.join(app.data, 'logs/app.log'))) console.log(app.log().split('\n').slice(-30).join('\n'));
  for (const { pid } of processesIn(app.folder)) try { process.kill(pid, 'SIGKILL'); } catch { /* Gone. */ }
  if (!installed) fs.rmSync(shortcut, { force: true });
});

const elsewhere = { skip: !process.env.SHINBOT_APP_ELSEWHERE };
const outside = elsewhere.skip ? null : new App(process.env.SHINBOT_APP_ELSEWHERE, fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-elsewhere-')));

test('macOS: asks to be moved to Applications before it starts anything, and can quit meanwhile', elsewhere, async () => {
  try {
    await outside.launch();
    await outside.page.getByRole('button', { name: 'Move', exact: true }).waitFor();
    await pause(3000);
    assert.deepEqual(processesIn(outside.folder).filter(({ command }) => /uvicorn|server\.js/.test(command)), []);
    await outside.close();
  } finally { outside.process.kill('SIGKILL'); }
});

test('macOS: starts where it is when it is not moved', elsewhere, async () => {
  try {
    await outside.launch();
    await outside.page.getByRole('button', { name: 'Not Now' }).click();
    await outside.ready();
    await outside.close();
  } finally { outside.process.kill('SIGKILL'); }
});

test('starts the bundled backend and shows the assistant without a password', async context => {
  assert.deepEqual(processesIn(app.folder), []);
  const started = Date.now();
  await app.launch(`--log-net-log=${networkLog}`);
  await app.ready();
  context.diagnostic(`First start took ${Date.now() - started} ms.`);
  const status = await app.page.evaluate(() => fetch('/auth/status').then(response => response.json()));
  assert.deepEqual(status, { claimed: true, authenticated: true });
  assert.equal(services().length, 4);
  if (process.env.SHINBOT_SCREENSHOT) { await pause(3000); await app.page.screenshot({ path: process.env.SHINBOT_SCREENSHOT }); }
});

test('the page gets the documented bridge and nothing else', async () => {
  const bridge = await app.page.evaluate(async () => ({
    keys: Object.keys(shinbotDesktop), updates: Object.keys(shinbotDesktop.updates), connection: Object.keys(shinbotDesktop.connection),
    frozen: Object.isFrozen(shinbotDesktop) && Object.isFrozen(shinbotDesktop.updates), mode: shinbotDesktop.mode, platform: shinbotDesktop.platform,
    state: await shinbotDesktop.updates.get(), at: await shinbotDesktop.connection.get(),
    node: [typeof require, typeof process, typeof window.shinbotPage],
  }));
  assert.deepEqual(bridge.keys, ['version', 'platform', 'mode', 'updates', 'connection', 'openLogs', 'setBadge', 'setBusy']);
  assert.deepEqual(bridge.updates.sort(), ['check', 'get', 'install', 'onChange', 'setChannel', 'setMode']);
  assert.deepEqual(bridge.connection.sort(), ['choose', 'get']);
  assert.equal(bridge.frozen, true);
  assert.deepEqual([bridge.mode, bridge.platform], ['local', process.platform]);
  assert.deepEqual(bridge.node, ['undefined', 'undefined', 'undefined']);
  // An unpacked folder is not an installation. On macOS there is no difference, and an app without an update key links to new versions.
  assert.equal(bridge.state.status, process.platform === 'darwin' ? 'idle' : 'unsupported');
  assert.equal(bridge.at.url, new URL(app.page.url()).origin);
});

test('Settings shows the browser of this computer as ready', async context => {
  await app.page.evaluate(() => { location.hash = '#/settings/browser'; });
  const panel = app.page.locator('[data-settings-panel="browser"]');
  // Without Chrome or Edge, as on GitHub's ARM computers, the app downloads Chromium first.
  await panel.locator('.pill.completed', { hasText: 'Ready' }).waitFor({ timeout: 240_000 });
  const text = await panel.innerText();
  assert.match(text, /Browser on this computer/);
  assert.doesNotMatch(text, /Setup needed|python -m/);
  context.diagnostic(await panel.locator('.list-item').first().innerText());
  if (process.env.SHINBOT_SCREENSHOT) await app.page.screenshot({ path: process.env.SHINBOT_SCREENSHOT.replace(/\.png$/, '-browser.png') });
  await app.page.evaluate(() => { location.hash = '#/chat'; });
});

test('the title bar follows a change of theme', async context => {
  await app.page.evaluate(() => { location.hash = '#/settings/appearance'; });
  // The app saves the colour in the same place where it paints the title bar.
  const follows = async (theme, look) => {
    await app.page.evaluate(value => { ShinBotTheme.set(value); }, theme);
    const color = await app.page.evaluate(() => document.querySelector('meta[name="theme-color"]').content);
    assert.match(color, look);
    await until(`the title bar turns ${theme}`, () => app.settings().window.color?.toLowerCase() === color.toLowerCase(), 10_000);
    return color;
  };
  context.diagnostic(`Light ${await follows('light', /^#[c-f]/i)}, dark ${await follows('dark', /^#[0-3]/)}.`);
  if (process.env.SHINBOT_SCREENSHOT) await app.page.screenshot({ path: process.env.SHINBOT_SCREENSHOT.replace(/\.png$/, '-dark.png') });
  await app.page.evaluate(() => { ShinBotTheme.set('system'); location.hash = '#/chat'; });
});

test('the window stays on the server and refuses other pages and permissions', async () => {
  const before = app.page.url();
  // The app's own pages can do more than a server's. (An ordinary link would open in the browser of
  // whoever runs this test.)
  await app.page.evaluate(() => { location.href = 'shinbot-app://local/connect.html'; });
  await pause(1000);
  assert.equal(app.page.url(), before);
  const permissions = await app.page.evaluate(async () => Object.fromEntries(await Promise.all(['camera', 'microphone', 'geolocation', 'notifications']
    .map(async name => [name, (await navigator.permissions.query({ name })).state]))));
  assert.deepEqual(permissions, { camera: 'denied', microphone: 'denied', geolocation: 'denied', notifications: 'granted' });
});

test('a page cannot send anything out, by WebRTC or by looking up a name', async context => {
  const arrived = await webRtcReaches(app.page);
  if (arrived) assert.deepEqual(arrived, { tcp: 0, udp: 0 });
  else context.diagnostic('This computer has no network address to test with.');
  await app.page.evaluate(() => {
    const link = Object.assign(document.createElement('link'), { rel: 'dns-prefetch', href: '//looked-up.example.com' });
    document.head.append(link);
  }); // The network log is complete when the app has closed; see there.
});

test('no program starts while running code is turned off', async () => {
  const calculators = () => processes().filter(({ program, command }) => /calc/i.test(path.basename(program) || command)).map(({ pid }) => pid);
  const before = calculators();
  const answer = await api('POST', '/api/plugins/mcp/connect', { id: 'x', name: 'X', server: { command: 'calc' } }); // No "transport" means a program.
  assert.equal(answer.status, 400);
  assert.match(JSON.stringify(answer.body), /Nothing was started/);
  await pause(2000);
  assert.deepEqual(calculators().filter(pid => !before.includes(pid)), []);
});

test('a page made by a bot moves the owner only after a click, and reads notes only with permission', async () => {
  const html = `<p role=status>Starting</p><button id=go>Go to jobs</button><button id=read>Read notes</button><script>
    const say = text => { document.querySelector('p').textContent = text; };
    document.querySelector('#go').onclick = () => shinbot.open('jobs').catch(error => say(error.message));
    document.querySelector('#read').onclick = () => shinbot.data('notes').then(notes => say(notes.map(note => note.body).join()), error => say(error.message));
    shinbot.open('home').then(() => 'Moved the owner', () => 'Stayed').then(result => { say(result); shinbot.storage.set('result', result); });
  </script>`;
  assert.ok((await api('POST', '/api/notes', { title: 'Diary', body: 'A private thought' })).status < 300);
  assert.equal((await api('POST', '/api/interface', { operation: 'save_page', page: { id: 'helper', title: 'Helper', placement: 'page', html } })).status, 200);
  await app.page.reload();
  const show = () => app.page.evaluate(() => { location.hash = '#/page/helper'; });
  await show();
  await app.page.locator('iframe[data-page="helper"]').waitFor();
  // Looking into the frame counts as using it, so the page reports its own attempt through its storage.
  await until('the page tries by itself', async () => (await api('POST', '/api/interface', { operation: 'get_data', id: 'helper', key: 'result' })).body?.value === 'Stayed', 20_000);
  assert.match(app.page.url(), /#\/page\/helper$/);
  const frame = app.page.frameLocator('iframe[data-page="helper"]'), says = () => frame.getByRole('status').innerText();
  assert.equal(await says(), 'Stayed');

  await frame.getByRole('button', { name: 'Read notes' }).click();
  const question = app.page.getByRole('group', { name: 'Permission for Helper' });
  await question.waitFor({ timeout: 10_000 });
  assert.match(await question.innerText(), /wants to read your notes/);
  assert.equal(await says(), 'Stayed');
  if (process.env.SHINBOT_SCREENSHOT) await app.page.screenshot({ path: process.env.SHINBOT_SCREENSHOT.replace(/\.png$/, '-page.png') });
  await question.getByRole('button', { name: 'Allow', exact: true }).click();
  await until('the page gets the notes', async () => await says() === 'A private thought', 10_000);

  await frame.getByRole('button', { name: 'Go to jobs' }).click();
  await until('the click changes the screen', () => app.page.url().endsWith('#/jobs'), 10_000);
});

test('notifications do not go through a service worker, which would crash the page', async context => {
  const refused = await app.page.evaluate(() => navigator.serviceWorker.register('/static/notification-worker.js').then(() => 'registered', error => error.message));
  assert.match(refused, /Not available/);
  // Windows shows these on the owner's screen, wherever the app's own window is.
  if (process.env.SHINBOT_TEST_HIDDEN) return context.diagnostic('Did not show a notification, because this run is hidden.');
  assert.equal(await app.page.evaluate(() => new Promise(resolve => {
    const notification = new Notification('ShinBot test', { silent: true });
    notification.onshow = () => { notification.close(); resolve('shown'); };
    notification.onerror = () => resolve('failed');
    setTimeout(() => resolve('nothing'), 5000);
  })) !== 'failed', true);
});

test('a second copy hands over to the first', async () => {
  const second = spawn(executable, [`--user-data-dir=${app.data}`], { stdio: 'ignore' });
  await within(20_000, new Promise(resolve => second.once('exit', resolve)), 'The second copy kept running.');
  assert.equal(services().length, 4);
});

test('the shell of the app is not a general Node program', async () => {
  const marker = path.join(app.data, 'ran');
  const child = spawn(executable, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`, `--user-data-dir=${app.data}`], { stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  await within(20_000, new Promise(resolve => child.once('exit', resolve)), 'The copy kept running.');
  assert.ok(!fs.existsSync(marker));
});

test('connects to a server by its address and comes back', async context => {
  // The first copy is the server. This one has its own data, like an app on another computer.
  const other = new App(executable, fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-other-')));
  const server = new URL(app.page.url()).origin;
  context.after(() => { if (other.process.exitCode === null) other.process.kill('SIGKILL'); });
  await other.launch();
  await other.ready();
  assert.equal(services().length, 8);
  // Without waiting for an answer, because the page that would get it is on its way out.
  const choose = () => other.page.evaluate(() => { shinbotDesktop.connection.choose(); });
  await choose();
  const submit = async address => { await other.page.fill('#address', address); await other.page.click('button[type=submit]'); };
  await other.page.waitForURL('**/connect.html');
  await submit('http://example.com');
  await until('a refusal of plain HTTP', async () => /https:\/\//.test(await other.page.textContent('#error')));
  await submit('127.0.0.1:9');
  await until('an explanation', async () => /Could not reach/.test(await other.page.textContent('#error')), 30_000);
  await submit(server);
  await until('the page of that server', () => other.page.url().startsWith(server), 30_000);
  await until('its own services stop', () => services().length === 4, 30_000);
  const view = await other.page.evaluate(async () => [shinbotDesktop.mode, await shinbotDesktop.connection.get(), (await fetch('/auth/status').then(response => response.json())).authenticated]);
  assert.deepEqual(view, ['remote', { mode: 'remote', url: server, bundled: true }, false]); // That server asks for its password.
  // Quitting has no services to stop here. The app remembers the server.
  await other.close();
  await other.launch();
  await until('the page of that server again', () => other.page.url().startsWith(server), 30_000);
  assert.equal(services().length, 4);
  // The network is open here, so the same attempt arrives. It proves that the test can tell.
  const arrived = await webRtcReaches(other.page);
  if (arrived) assert.ok(arrived.tcp > 0 && arrived.udp > 0, JSON.stringify(arrived));
  await choose();
  await other.page.waitForURL('**/connect.html');
  // A server on the owner's network, without HTTPS. Browsers leave some features out of its pages.
  if (networkAddress()) {
    const plain = http.createServer((request, response) => {
      const health = request.url === '/health';
      response.writeHead(200, { 'content-type': health ? 'application/json' : 'text/html' }).end(health ? '{"ok":true,"version":"0.1.0"}' : '<title>Plain</title>');
    });
    await new Promise(resolve => plain.listen(0, networkAddress(), resolve));
    context.after(() => { plain.closeAllConnections(); plain.close(); });
    const address = `http://${networkAddress()}:${plain.address().port}`;
    await submit(address);
    await until('the page of the plain server', () => other.page.url().startsWith(address), 30_000);
    assert.deepEqual(await other.page.evaluate(() => [isSecureContext, window.shinbotDesktop?.mode, typeof window.shinbotDesktop?.setBusy]), [false, 'remote', 'function']);
    await choose();
    await other.page.waitForURL('**/connect.html');
  }
  await other.page.click('text=Use this computer');
  await until('the bundled backend is back', () => /^http:\/\/127/.test(other.page.url()) && !other.page.url().startsWith(server), 120_000);
  assert.equal(other.settings().server, null);
  await other.close();
  await until('its services stop', () => services().length === 4, 30_000);
});

test('closing the window stops everything cleanly', async () => {
  await app.close();
  await gone();
  assert.doesNotMatch(app.log(), /did not stop in time/);
  const network = fs.readFileSync(networkLog, 'utf8');
  assert.match(network, /\/auth\/desktop/); // It did record.
  assert.doesNotMatch(network, /looked-up/);
});

test('opens again with the same data, and killing the app stops the services', async () => {
  const { ports } = app.settings();
  await app.launch();
  await app.ready();
  assert.deepEqual(app.settings().ports, ports);
  assert.equal(services().length, 4);
  app.process.kill('SIGKILL'); // Only the main process, like a crash or the task manager.
  await app.exited;
  await gone();
});

test('an update that cannot start offers the copy of the data it made', async () => {
  const identity = path.join(app.backend, 'backend.json'), server = path.join(app.backend, 'runtime/dist/server.js');
  const original = fs.readFileSync(identity, 'utf8');
  const { version } = app.settings().backend.good;
  fs.writeFileSync(identity, JSON.stringify({ ...JSON.parse(original), id: 'another' }));
  fs.renameSync(server, `${server}.off`);
  try {
    await app.launch();
    await until('the failure page', () => app.page.url().endsWith('/failed.html'), 120_000);
    assert.match(await app.page.textContent('#message'), /runtime service keeps stopping/);
    assert.match(await app.page.textContent('#detail'), /Cannot find module/);
    assert.ok((await app.page.textContent('#restore-note')).includes(version));
    assert.equal(await app.page.isVisible('text=Restore backup'), true);
    if (process.env.SHINBOT_SCREENSHOT) await app.page.screenshot({ path: process.env.SHINBOT_SCREENSHOT.replace(/\.png$/, '-failed.png') });
    await until('the other services stop', () => services().length === 0, 30_000);
    fs.writeFileSync(path.join(app.data, 'data/control-data/written-by-the-update'), '');
    fs.renameSync(`${server}.off`, server);
    await app.page.click('text=Restore backup');
    await app.ready();
    assert.ok(!fs.existsSync(path.join(app.data, 'data/control-data/written-by-the-update')));
    const status = await app.page.evaluate(() => fetch('/auth/status').then(response => response.json()));
    assert.deepEqual(status, { claimed: true, authenticated: true });
    assert.deepEqual(app.settings().backend, { good: { id: 'another', version }, pending: null });
    await app.close();
    await gone();
  } finally {
    if (fs.existsSync(`${server}.off`)) fs.renameSync(`${server}.off`, server);
    fs.writeFileSync(identity, original);
  }
});
