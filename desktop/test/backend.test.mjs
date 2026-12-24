import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Backend, START_ORDER, choosePorts, layout, serviceCommand, serviceEnvironment } from '../src/backend.js';

const stub = fileURLToPath(new URL('./stub-service.mjs', import.meta.url));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const until = async (check, limit = 8000) => { const end = Date.now() + limit; while (!await check()) { if (Date.now() > end) throw new Error('Timed out waiting.'); await new Promise(resolve => setTimeout(resolve, 50)); } };

function create({ behaviour = {}, timings = {}, ports } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-backend-'));
  return new Backend({
    directory: root, data: path.join(root, 'data'), logs: path.join(root, 'logs'), ports,
    command: (name, parts, chosen) => [process.execPath, stub, name, String(chosen[name]), behaviour[name] ?? 'normal'],
    timings: { retry: 100, stop: 1500, start: 15_000, ...timings },
  });
}
const pids = backend => [...backend.children.values()].map(child => child.pid);

test('starts four services, gives each only its own credentials, and stops cleanly', async () => {
  const backend = create();
  const chosen = [];
  backend.on('ports', ports => chosen.push(ports));
  await backend.start();
  assert.equal(chosen.length, 1);
  assert.equal(new Set(Object.values(chosen[0])).size, 4);
  const tokens = {};
  for (const name of START_ORDER) {
    const environment = await (await fetch(`http://127.0.0.1:${backend.ports[name]}/environment`)).json();
    tokens[name] = Object.keys(environment).filter(key => key.endsWith('_TOKEN')).sort();
    assert.equal(environment.SHINBOT_INSTALLATION, 'app');
    assert.equal(environment.SHINBOT_STOP_ON_STDIN_CLOSE, '1');
    assert.equal(environment.SHINBOT_ORIGIN, backend.origin);
  }
  assert.deepEqual(tokens, {
    runtime: ['SHINBOT_SERVICE_TOKEN'], computer: ['SHINBOT_EXECUTOR_TOKEN'], browser: ['SHINBOT_EXECUTOR_TOKEN'],
    control: ['SHINBOT_BROWSER_TOKEN', 'SHINBOT_COMPUTER_TOKEN', 'SHINBOT_DESKTOP_TOKEN', 'SHINBOT_SERVICE_TOKEN'],
  });
  const running = pids(backend);
  await Promise.all([backend.stop(), backend.stop()]);
  assert.deepEqual(running.map(alive), [false, false, false, false]);
  for (const name of START_ORDER) assert.match(backend.tail(name), new RegExp(`${name} stopped`)); // Ended by itself, not killed.
});

test('new secrets on every launch', () => {
  const [a, b] = [create(), create()];
  assert.ok(a.desktopToken.length >= 32);
  assert.notEqual(a.desktopToken, b.desktopToken);
  assert.equal(new Set(Object.values(a.tokens)).size, 4);
});

test('restarts a service that crashes', async () => {
  const backend = create();
  await backend.start();
  const before = backend.children.get('computer').pid;
  await fetch(`http://127.0.0.1:${backend.ports.computer}/crash`).catch(() => {});
  await until(() => backend.children.get('computer').pid !== before);
  await until(() => fetch(`http://127.0.0.1:${backend.ports.computer}/environment`).then(r => r.ok, () => false));
  await backend.stop();
  assert.ok(pids(backend).every(pid => !alive(pid)));
});

test('gives up on a service that cannot run, names it, keeps its log and stops the rest', async () => {
  const backend = create({ behaviour: { control: 'crash' } });
  await assert.rejects(backend.start(), error => error.service === 'control' && /keeps stopping \(code 3\)/.test(error.message));
  assert.match(backend.tail('control'), /broken on purpose/);
  assert.ok(pids(backend).every(pid => !alive(pid)));
});

test('a program that is missing is reported as a failure', async () => {
  const backend = create();
  backend.command = () => [path.join(os.tmpdir(), 'no-such-program')];
  await assert.rejects(backend.start(), /keeps stopping \(.*ENOENT/);
});

test('reports a service that never becomes healthy', async () => {
  const backend = create({ timings: { start: 6_000 } }); // Enough for the other three on a busy machine.
  const original = backend.command;
  backend.command = (name, ...rest) => name === 'browser' ? [process.execPath, '-e', 'process.stdin.resume().on("end", () => process.exit())'] : original(name, ...rest);
  await assert.rejects(backend.start(), error => error.service === 'browser' && /in time/.test(error.message));
  assert.ok(pids(backend).every(pid => !alive(pid)));
});

test('ends a service that ignores the request to stop, with everything it started', async () => {
  const backend = create({ behaviour: { computer: 'grandchild' }, timings: { stop: 300 } });
  await backend.start();
  await until(() => /grandchild \d+/.test(backend.tail('computer')));
  const grandchild = Number(backend.tail('computer').match(/grandchild (\d+)/)[1]);
  assert.ok(alive(grandchild));
  await backend.stop();
  await until(() => !alive(grandchild));
  assert.ok(pids(backend).every(pid => !alive(pid)));
});

test('stopping during the start leaves nothing running', async () => {
  const backend = create();
  const starting = backend.start().catch(() => {});
  await until(() => backend.children.size === 4);
  await backend.stop();
  await starting;
  assert.ok(pids(backend).every(pid => !alive(pid)));
});

test('services stop when the app itself is killed', async () => {
  const script = `
    const { Backend } = await import(${JSON.stringify(new URL('../src/backend.js', import.meta.url).href)});
    const root = process.argv[1];
    const backend = new Backend({ directory: root, data: root + '/data', logs: root + '/logs',
      command: (name, parts, ports) => [process.execPath, ${JSON.stringify(stub)}, name, String(ports[name])] });
    await backend.start();
    console.log(JSON.stringify([...backend.children.values()].map(child => child.pid)));`;
  const app = spawn(process.execPath, ['--input-type=module', '-e', script, fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-kill-'))], { stdio: ['ignore', 'pipe', 'inherit'] });
  const services = JSON.parse(await new Promise(resolve => app.stdout.once('data', resolve)));
  assert.ok(services.every(alive));
  app.kill('SIGKILL');
  await until(() => !services.some(alive));
});

test('saved ports are kept while they are free', async () => {
  const first = await choosePorts();
  assert.deepEqual(await choosePorts(first), first);
  const blocker = net.createServer();
  await new Promise(resolve => blocker.listen(first.control, '127.0.0.1', resolve));
  const second = await choosePorts(first);
  blocker.close();
  assert.notEqual(second.control, first.control);
  assert.equal(second.runtime, first.runtime);
});

test('commands and paths match the staged backend', () => {
  const ports = { runtime: 1, computer: 2, browser: 3, control: 4 };
  const parts = layout('/b', 'linux');
  assert.deepEqual(serviceCommand('runtime', parts, ports), [parts.node, parts.server]);
  const control = serviceCommand('control', parts, ports);
  assert.ok(control.includes('--factory') && control.includes('127.0.0.1') && control.includes('4'));
  assert.ok(serviceCommand('computer', parts, ports).includes('shinbot.services.computer:app'));
  assert.match(layout('C:\\b', 'win32').python, /python\.exe$/);
});

test('the browser and shell found on this computer are handed over', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-programs-'));
  const chrome = path.join(root, 'Google/Chrome/Application/chrome.exe'), bash = path.join(root, 'Git/bin/bash.exe');
  for (const file of [chrome, bash]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); }
  if (process.platform !== 'win32') return;
  const context = { parts: layout(root), ports: {}, tokens: {}, data: root, env: { ProgramFiles: root, PATH: '' } };
  const environment = serviceEnvironment('browser', context);
  assert.equal(environment.SHINBOT_BROWSER_EXECUTABLE, chrome);
  assert.equal(environment.SHINBOT_SHELL, bash);
  const without = serviceEnvironment('browser', { ...context, env: { PATH: '' } });
  assert.ok(!('SHINBOT_SHELL' in without) && !('SHINBOT_BROWSER_EXECUTABLE' in without));
});
