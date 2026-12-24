// Installs version A on Windows, updates it to version B from a local feed, and removes it again.
//
//   npm run stage
//   node test/e2e/build-update.mjs
//   npm run test:update
//
// It installs for the current user under its own name ("ShinBot Update Test") into TEMP. The data
// stays next to the builds. The download folder has a fixed place in AppData, and a link sends its
// contents to TEMP too.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { DATA, FEED_PORT, NAME, OUTPUT, VERSIONS } from './build-update.mjs';
import { App, pause, processes, processesIn, until, within } from './harness.mjs';

const [A, B] = VERSIONS;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-update-'));
const folder = path.join(root, 'app');
// The installer always finds this folder in the real AppData, the app through LOCALAPPDATA.
const CACHE = 'shinbot-update-test-updater';
const cache = path.join(process.env.LOCALAPPDATA, CACHE);
const downloaded = path.join(root, CACHE);
process.env.LOCALAPPDATA = root;
const app = new App(path.join(folder, `${NAME}.exe`), DATA);
const installer = version => path.join(OUTPUT, version, `ShinBot-${version}-x64.exe`);

// ---- A stand-in for the GitHub releases of the project

let published = null;
let requests = [];
let sent = 0;
const feed = http.createServer((request, response) => {
  requests.push(request.url);
  const url = new URL(request.url, `http://127.0.0.1:${FEED_PORT}`);
  if (url.pathname === '/releases') {
    const names = published ? fs.readdirSync(path.join(OUTPUT, published)).filter(name => /^(latest\.yml|ShinBot-.*)$/.test(name)) : [];
    return response.end(JSON.stringify(published ? [{
      tag_name: `v${published}`, draft: false, prerelease: true, body: 'Test notes.',
      assets: names.map(name => ({ name, browser_download_url: `http://127.0.0.1:${FEED_PORT}/download/v${published}/${name}` })),
    }] : []));
  }
  const [, version, name] = url.pathname.match(/^\/download\/v([^/]+)\/([^/]+)$/) ?? [];
  const file = VERSIONS.includes(version) && path.join(OUTPUT, version, name);
  if (!file || !fs.existsSync(file)) { response.statusCode = 404; return response.end(); }
  const size = fs.statSync(file).size;
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d+)?$/);
  const [start, end] = range ? [Number(range[1]), Number(range[2] ?? size - 1)] : [0, size - 1];
  response.writeHead(range ? 206 : 200, { 'content-length': end - start + 1, 'accept-ranges': 'bytes', ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) });
  sent += end - start + 1;
  fs.createReadStream(file, { start, end }).pipe(response);
});

// ---- Steps

async function run(program, args) {
  // NSIS wants /D last and without quotes, even when the folder has spaces.
  const child = spawn(program, args, { stdio: 'ignore', windowsVerbatimArguments: true });
  const ended = new Promise((resolve, reject) => child.once('exit', resolve).once('error', reject));
  try { return await within(300_000, ended, `${path.basename(program)} did not finish.`); } catch (error) { child.kill(); throw error; }
}

// Every step continues where the one before it stopped.
let broken = false;
const step = (name, work) => test(name, async context => {
  if (broken) return context.skip('An earlier step failed.');
  broken = true;
  try { await work(context); } catch (error) {
    try { console.log(app.log().split('\n').slice(-30).join('\n')); } catch { console.log('The app wrote no log.'); }
    console.log(processesIn(folder).map(({ pid, command }) => `${pid} ${command.slice(0, 200)}`).join('\n'));
    throw error;
  }
  broken = false;
});

async function installFresh() {
  await idle();
  fs.rmSync(cache, { force: true, recursive: true });
  for (const old of [DATA, downloaded]) fs.rmSync(old, { force: true, recursive: true, maxRetries: 10, retryDelay: 500 });
  fs.mkdirSync(downloaded);
  fs.symlinkSync(downloaded, cache, 'junction');
  const started = Date.now();
  assert.equal(await run(installer(A), ['/S', `/D=${folder}`]), 0);
  console.log(`Installing took ${Math.round((Date.now() - started) / 1000)} s.`);
  requests = [];
  sent = 0;
}

async function uninstall() {
  // Without _?= the uninstaller copies itself to TEMP and returns before it has finished.
  assert.equal(await run(path.join(folder, `Uninstall ${NAME}.exe`), ['/S', `_?=${folder}`]), 0);
  assert.ok(!fs.existsSync(app.executable), 'The program is still there.');
}

const state = () => app.page.evaluate(() => shinbotDesktop.updates.get());
const call = (name, value) => app.page.evaluate(([method, argument]) => shinbotDesktop.updates[method](argument), [name, value]);
const reaches = (status, limit = 180_000) => until(`the update is ${status}`, async () => (await state()).status === status, limit);
const downloads = () => requests.filter(url => url.endsWith('.exe')).length;
const installing = () => processes().some(({ command }) => /ShinBot-0\.9\.0-alpha/.test(command));
const idle = () => until('installers and the app end', () => processesIn(folder).length === 0 && !installing(), 240_000);
const starts = version => app.log().split('\n').filter(line => line.includes(`ShinBot ${version} started`)).length;

// The updated app was started by its installer, without a debugging port. Its log and its services tell.
async function restartedInto(version) {
  const started = Date.now();
  await until(`${version} runs`, () => starts(version) === 1, 300_000);
  await until(`the backend of ${version} is ready`, () => /Backend .* is ready/.test(app.log().split(`ShinBot ${version} started`)[1]), 180_000);
  console.log(`${version} was ready ${Math.round((Date.now() - started) / 1000)} s after the restart.`);
  const { control } = app.settings().ports;
  assert.equal((await fetch(`http://127.0.0.1:${control}/health`)).status, 200);
  backedUp();
  const main = processesIn(folder).find(({ program, command }) => program.endsWith(`${NAME}.exe`) && !command.includes('--type='));
  execFileSync('taskkill.exe', ['/PID', String(main.pid)], { stdio: 'ignore' });
  await idle();
}

// The data of the old version was copied before the new backend touched it.
function backedUp() {
  const [copy, ...others] = fs.readdirSync(path.join(DATA, 'backups'));
  assert.equal(others.length, 0);
  assert.ok(fs.statSync(path.join(DATA, 'backups', copy, 'control-data')).isDirectory());
  assert.deepEqual([app.settings().backend.good.id, app.settings().backend.pending], [`backend-${B}`, null]);
}

before(async () => {
  assert.equal(process.platform, 'win32', 'This test is for Windows.');
  assert.ok(!fs.existsSync(cache) || fs.lstatSync(cache).isSymbolicLink(), `${cache} is in use.`);
  await new Promise(resolve => feed.listen(FEED_PORT, '127.0.0.1', resolve));
});

after(async () => {
  await until('installers end', () => !installing(), 240_000).catch(() => {}); // They would start the app again.
  await pause(3_000);
  for (const { pid } of processesIn(folder)) try { process.kill(pid, 'SIGKILL'); } catch { /* Gone. */ }
  await idle().catch(() => {}); // The uninstaller gives up while they are still closing.
  if (fs.existsSync(app.executable)) await uninstall();
  feed.closeAllConnections();
  feed.close();
  fs.rmSync(cache, { force: true, recursive: true });
  for (const old of [DATA, root]) fs.rmSync(old, { force: true, recursive: true, maxRetries: 10, retryDelay: 500 });
});

step('off: looks only when asked, and downloads nothing', async () => {
  await installFresh();
  await app.launch();
  await app.ready();
  assert.equal((await state()).current, A);
  await call('setMode', 'off');
  published = B;
  requests = [];
  await pause(20_000); // The first automatic check would come after 15 seconds.
  assert.deepEqual(requests, []);
  const found = await call('check');
  assert.deepEqual([found.status, found.available, found.manual], ['available', B, false]);
  await pause(3_000);
  assert.equal((await state()).status, 'available');
  assert.equal(downloads(), 0);
  await app.close();
  await idle();
  await app.launch();
  await app.ready();
  assert.deepEqual([(await state()).current, (await state()).mode], [A, 'off']); // Quitting installed nothing.
});

step('ask: waits for a click, then restarts into the new version', async context => {
  await call('setMode', 'ask');
  await reaches('available');
  await pause(3_000);
  assert.equal(downloads(), 0);
  await call('install');
  await reaches('ready');
  context.diagnostic(`The feed sent ${(sent / 1e6).toFixed(1)} MB for an installer of ${(fs.statSync(installer(B)).size / 1e6).toFixed(1)} MB.`);
  assert.equal(starts(B), 0);
  await call('install').catch(() => {}); // The page goes away with the app.
  await restartedInto(B);
  assert.equal(app.settings().updates.mode, 'ask');
});

step('automatic: downloads by itself and installs on quit', async () => {
  await installFresh();
  await app.launch();
  await app.ready();
  assert.equal((await state()).mode, 'automatic');
  await reaches('ready');
  assert.equal(starts(B), 0);
  await app.close();
  await idle();
  assert.equal(starts(B), 0); // Quitting means quitting.
  await app.launch();
  await app.ready();
  assert.deepEqual([(await state()).current, (await state()).status === 'error'], [B, false]);
  backedUp();
  await app.close();
  await idle();
});

step('a working bot holds the restart back until it is done', async () => {
  await installFresh();
  await app.launch();
  await app.ready();
  await reaches('ready');
  // The assistant's page reports its own bots, and here none is working. A page of the same server
  // without its script leaves the report to this test.
  await app.page.goto(new URL('/health', app.page.url()).href);
  await app.page.evaluate(() => shinbotDesktop.setBusy(true));
  await call('install');
  assert.equal((await state()).waiting, true);
  await pause(8_000);
  assert.deepEqual([(await state()).status, starts(B)], ['ready', 0]);
  await app.page.evaluate(() => { shinbotDesktop.setBusy(false); });
  await restartedInto(B);
});

step('uninstalling removes the program and keeps the data', async () => {
  await uninstall();
  assert.ok(!fs.existsSync(path.join(folder, 'resources')));
  assert.ok(fs.existsSync(path.join(DATA, 'data/control-data')));
});
