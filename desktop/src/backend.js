// Starts and stops the four services of the bundled backend and restarts one that fails.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { childPath, findBrowser, findGitBash, systemEnvironment } from './system.js';

export const START_ORDER = ['runtime', 'computer', 'browser', 'control'];
// Stop intake before the services that carry out its actions.
export const STOP_ORDER = ['control', 'runtime', 'computer', 'browser'];
const HOST = '127.0.0.1';
const LOG_LIMIT = 10_000_000;

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const token = () => randomBytes(32).toString('base64url');

function freePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', error => preferred ? resolve(freePort()) : reject(error));
    probe.listen({ port: preferred, host: HOST, exclusive: true }, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// Keep the saved ports when they are free: browser storage and sign-in callbacks depend on the origin.
export async function choosePorts(saved = {}) {
  const ports = {};
  for (const name of START_ORDER) {
    let port = await freePort(saved[name]);
    while (Object.values(ports).includes(port)) port = await freePort();
    ports[name] = port;
  }
  return ports;
}

// Where the parts of a staged backend are. See scripts/stage-backend.mjs.
export function layout(directory, platform = process.platform) {
  const windows = platform === 'win32';
  return {
    python: path.join(directory, windows ? 'python/python.exe' : 'python/bin/python3.13'),
    node: path.join(directory, windows ? 'node/node.exe' : 'node/bin/node'),
    server: path.join(directory, 'runtime/dist/server.js'),
    skills: path.join(directory, 'skills/node_modules/skills/bin/cli.mjs'),
  };
}

export function readBackend(directory) {
  try { return JSON.parse(fs.readFileSync(path.join(directory, 'backend.json'), 'utf8')); } catch { return null; }
}

export function serviceCommand(name, parts, ports) {
  if (name === 'runtime') return [parts.node, parts.server];
  const app = name === 'control' ? 'shinbot.app:create_app' : `shinbot.services.${name}:app`;
  // Isolated mode ignores PYTHON* variables, so the flags carry those settings: no bytecode files,
  // no output buffering, UTF-8.
  return [parts.python, '-I', '-B', '-u', '-X', 'utf8', '-m', 'uvicorn', app, '--host', HOST, '--port', String(ports[name]),
    '--no-access-log', '--timeout-graceful-shutdown', '5', ...(name === 'control' ? ['--factory'] : [])];
}

export function serviceEnvironment(name, { parts, ports, tokens, data, env = process.env, platform = process.platform }) {
  const bash = findGitBash(env, platform);
  const browser = findBrowser(env, platform);
  const search = childPath({ env, platform, bash, bundled: [path.dirname(parts.node), path.dirname(parts.python)] });
  const url = service => `http://${HOST}:${ports[service]}`;
  const values = {
    ...systemEnvironment(env, platform),
    PATH: search,
    SHINBOT_DATA: path.join(data, 'control-data'),
    SHINBOT_RUNTIME_DATA: path.join(data, 'runtime-data'),
    SHINBOT_BROWSER_DATA: path.join(data, 'browser-data'),
    SHINBOT_EXECUTOR_DATA: path.join(data, 'computer-data'),
    SHINBOT_WORKSPACE: path.join(data, 'workspace'),
    // An address, not "localhost": another program could answer for that name over IPv6.
    SHINBOT_ORIGIN: url('control'),
    SHINBOT_CONTROL_URL: url('control'),
    SHINBOT_RUNTIME_URL: url('runtime'),
    SHINBOT_COMPUTER_URL: url('computer'),
    SHINBOT_BROWSER_URL: url('browser'),
    SHINBOT_INSTALLATION: 'app',
    SHINBOT_NATIVE_EXECUTION: '1',
    SHINBOT_BROWSER_VIEW: 'native',
    SHINBOT_HEADLESS: '1',
    SHINBOT_SAFE_MODE: '0',
    SHINBOT_STOP_ON_STDIN_CLOSE: '1',
    SHINBOT_CHILD_PATH: search,
    SHINBOT_SKILLS_CLI: parts.skills,
    ...(bash && { SHINBOT_SHELL: bash }),
    ...(browser && { SHINBOT_BROWSER_EXECUTABLE: browser }),
  };
  if (name === 'runtime') return { ...values, HOST, PORT: String(ports.runtime), SHINBOT_SERVICE_TOKEN: tokens.runtime };
  Object.assign(values, {
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PLAYWRIGHT_BROWSERS_PATH: path.join(data, 'browsers'),
    PLAYWRIGHT_NODEJS_PATH: parts.node,
  });
  // Each service holds only the credentials it uses.
  if (name === 'control') {
    return { ...values, SHINBOT_SERVICE_TOKEN: tokens.runtime, SHINBOT_COMPUTER_TOKEN: tokens.computer, SHINBOT_BROWSER_TOKEN: tokens.browser,
      SHINBOT_DESKTOP_TOKEN: tokens.desktop };
  }
  return { ...values, SHINBOT_EXECUTOR_TOKEN: tokens[name] };
}

export class Backend extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.directory the staged backend
   * @param {string} options.data folder for the services' data
   * @param {string} options.logs folder for the services' logs
   * @param {object} [options.ports] ports used last time
   * @param {Function} [options.command] replaces serviceCommand in tests
   * Emits 'ports' (once chosen), 'log' and 'failed' (a service cannot be kept running).
   */
  constructor({ directory, data, logs, ports = {}, command = serviceCommand, timings = {} }) {
    super();
    Object.assign(this, { data, logs, command, savedPorts: ports, parts: layout(directory) });
    this.timings = { start: 120_000, poll: 200, retry: 5_000, stop: 10_000, attempts: 4, window: 120_000, ...timings };
    this.children = new Map();
    this.failures = new Map();
    this.stopping = null;
    this.tokens = { runtime: token(), computer: token(), browser: token(), desktop: token() };
  }

  get origin() { return `http://${HOST}:${this.ports.control}`; }
  get desktopToken() { return this.tokens.desktop; }
  logFile(name) { return path.join(this.logs, `${name}.log`); }

  async start() {
    fs.mkdirSync(this.data, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.logs, { recursive: true, mode: 0o700 });
    this.ports = await choosePorts(this.savedPorts);
    this.emit('ports', this.ports);
    for (const name of START_ORDER) this.#launch(name);
    this.rotation = setInterval(() => START_ORDER.forEach(name => this.#rotate(name)), 60_000);
    this.rotation.unref();
    const failed = new Promise((_, reject) => this.once('failed', reject));
    failed.catch(() => {});
    try {
      await Promise.race([failed, Promise.all(START_ORDER.map(name => this.#healthy(name)))]);
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  // Services stop by themselves when their standard input closes. That also covers a crash of this
  // app, because the system then closes the pipes.
  stop() {
    this.stopping ??= (async () => {
      clearInterval(this.rotation);
      if (this.download) killTree(this.download);
      for (const name of STOP_ORDER) {
        const child = this.children.get(name);
        if (!child || child.ended) continue;
        child.stdin.end();
        if (await Promise.race([child.finished.then(() => true), pause(this.timings.stop).then(() => false)])) continue;
        this.emit('log', `${name} did not stop in time and was ended.`);
        await killTree(child);
      }
    })();
    return this.stopping;
  }

  // With no Chrome or Edge to borrow, fetch the Chromium that the browser service expects. Playwright
  // does nothing when it is already there.
  installBrowser() {
    if (findBrowser() || this.stopping) return;
    const log = fs.openSync(this.logFile('browser-download'), 'a', 0o600);
    const child = spawn(this.parts.python, ['-I', '-B', '-u', '-X', 'utf8', '-m', 'playwright', 'install', 'chromium'], {
      cwd: this.data, env: serviceEnvironment('browser', this), stdio: ['ignore', log, log], windowsHide: true, detached: process.platform !== 'win32',
    });
    fs.closeSync(log);
    child.finished = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); }).then(() => { child.ended = true; });
    this.download = child;
  }

  // The end of a service's log, for the failure page.
  tail(name, lines = 25) {
    try { return fs.readFileSync(this.logFile(name), 'utf8').trimEnd().split('\n').slice(-lines).join('\n'); } catch { return ''; }
  }

  #launch(name) {
    if (this.stopping) return;
    this.#rotate(name);
    const [program, ...args] = this.command(name, this.parts, this.ports);
    const log = fs.openSync(this.logFile(name), 'a', 0o600);
    const child = spawn(program, args, {
      cwd: this.data,
      env: serviceEnvironment(name, this),
      // The services write to their logs directly, so output survives a crash of this app.
      stdio: ['pipe', log, log],
      windowsHide: true,
      detached: process.platform !== 'win32', // A process group of its own, so its children can be ended with it.
    });
    fs.closeSync(log);
    this.children.set(name, child);
    child.stdin.on('error', () => {}); // The service closed its end first.
    child.finished = new Promise(resolve => {
      const done = reason => {
        if (child.ended) return;
        child.ended = true;
        resolve();
        this.#ended(name, reason);
      };
      child.once('exit', (code, signal) => done(signal ?? `code ${code}`));
      child.once('error', error => done(error.message));
    });
  }

  #ended(name, reason) {
    if (this.stopping) return;
    const now = Date.now();
    const recent = [...(this.failures.get(name) ?? []), now].filter(at => now - at < this.timings.window);
    this.failures.set(name, recent);
    this.emit('log', `${name} stopped (${reason}).`);
    if (recent.length >= this.timings.attempts) {
      this.emit('failed', Object.assign(new Error(`The ${name} service keeps stopping (${reason}).`), { service: name }));
      return;
    }
    setTimeout(() => this.#launch(name), this.timings.retry);
  }

  async #healthy(name) {
    const credential = { runtime: 'runtime', computer: 'computer', browser: 'browser' }[name];
    const url = `http://${HOST}:${this.ports[name]}${name === 'runtime' ? '/v1/health' : '/health'}`;
    const deadline = Date.now() + this.timings.start;
    while (Date.now() < deadline && !this.stopping) {
      try {
        const response = await fetch(url, {
          headers: credential ? { authorization: `Bearer ${this.tokens[credential]}` } : {},
          signal: AbortSignal.timeout(5_000),
        });
        await response.body?.cancel();
        // An answer counts only while our own process is alive, not when something else took the port.
        if (response.ok && !this.children.get(name).ended) return;
      } catch { /* Not listening yet. */ }
      await pause(this.timings.poll);
    }
    throw Object.assign(new Error(`The ${name} service did not start in time.`), { service: name });
  }

  // Services keep their logs open in append mode, so an oversized one is copied and emptied in place.
  #rotate(name) {
    const file = this.logFile(name);
    try {
      if (fs.statSync(file).size < LOG_LIMIT) return;
      fs.copyFileSync(file, file.replace(/\.log$/, '.1.log'));
      fs.truncateSync(file);
    } catch { /* No log yet. */ }
  }
}

async function killTree(child) {
  if (child.ended) return;
  if (process.platform === 'win32') {
    await new Promise(resolve => {
      const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('exit', resolve).once('error', resolve);
    });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already gone. */ }
  }
  await Promise.race([child.finished, pause(5_000)]);
}
