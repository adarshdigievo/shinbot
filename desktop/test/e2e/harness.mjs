// Drives a packaged app. Its fuses are on, so Playwright cannot attach to the main process; the
// tests see what an owner sees (the page) and what the system sees (processes and files).
import { execFileSync, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export async function until(what, check, limit = 60_000) {
  const end = Date.now() + limit;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await pause(250);
  }
}

export async function within(milliseconds, promise, message) {
  let timer;
  const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

export function processes() {
  if (process.platform === 'win32') {
    const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
    return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { maxBuffer: 1 << 26 }).toString())
      .map(item => ({ pid: item.ProcessId, program: item.ExecutablePath ?? '', command: item.CommandLine ?? '' }));
  }
  return execFileSync('ps', ['-eww', '-o', 'pid=,args='], { maxBuffer: 1 << 26 }).toString().split('\n')
    .map(line => line.trim().match(/^(\d+) (.*)$/)).filter(Boolean).map(([, pid, command]) => ({ pid: Number(pid), program: command, command }));
}

// This computer's address on its own network.
export function networkAddress() {
  return Object.values(os.networkInterfaces()).flat().find(({ family, internal }) => family === 'IPv4' && !internal)?.address ?? null;
}

// Lets a page try WebRTC against listeners on this computer's own network address, and tells what
// arrived there. No policy of a page stops WebRTC, so this shows what the app itself allows.
export async function webRtcReaches(page) {
  const address = networkAddress();
  if (!address) return null;
  const arrived = { tcp: 0, udp: 0 };
  const tcp = net.createServer(socket => { arrived.tcp++; socket.on('error', () => {}).destroy(); });
  const udp = dgram.createSocket('udp4').on('message', () => { arrived.udp++; });
  await new Promise(resolve => tcp.listen(0, address, resolve));
  await new Promise(resolve => udp.bind(0, address, resolve));
  const [a, b] = [`${address}:${tcp.address().port}`, `${address}:${udp.address().port}`];
  await page.evaluate(async servers => {
    for (const urls of servers) {
      const connection = new RTCPeerConnection({ iceServers: [{ urls, username: 'data', credential: 'data' }] });
      connection.createDataChannel('data');
      await connection.setLocalDescription(await connection.createOffer());
      await new Promise(resolve => setTimeout(resolve, 1500));
      connection.close();
    }
  }, [`turn:${a}?transport=tcp`, `turn:${b}?transport=udp`, `stun:${b}`]);
  tcp.close();
  udp.close();
  return arrived;
}

// Presses the close button of the app's window. taskkill without /F would ask whichever window it finds
// first, and on a desktop that is not shown Windows adds some of its own to every program.
export function closeWindow(pid) {
  const script = `
$api = Add-Type -PassThru -Namespace Test -Name Windows -MemberDefinition @'
[DllImport("user32", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string kind, string title);
[DllImport("user32")] public static extern int GetWindowThreadProcessId(IntPtr window, out int process);
[DllImport("user32")] public static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32")] public static extern bool PostMessageW(IntPtr window, int message, IntPtr a, IntPtr b);
'@
$window = [IntPtr]::Zero; $found = 0; $owner = 0
while (($window = $api::FindWindowExW([IntPtr]::Zero, $window, 'Chrome_WidgetWin_1', [NullString]::Value)) -ne [IntPtr]::Zero) {
  [void]$api::GetWindowThreadProcessId($window, [ref]$owner)
  if ($owner -eq ${pid} -and $api::IsWindowVisible($window)) { $found++; [void]$api::PostMessageW($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
}
$found`;
  const found = execFileSync('powershell.exe', ['-NoProfile', '-Command', '-'], { input: `${script}\n\n` }).toString().trim();
  if (found !== '1') throw new Error(`Expected one window to close, found: ${found}`);
}

// The app, its services and whatever they started from the same folder.
export function processesIn(folder) {
  const inside = (path.resolve(folder) + path.sep).toLowerCase();
  return processes().filter(({ program }) => program.toLowerCase().startsWith(inside));
}

export class App {
  constructor(executable, data) {
    // On macOS the helpers and the backend are elsewhere in the .app folder.
    const folder = process.platform === 'darwin' ? path.resolve(executable, '../../..') : path.dirname(executable);
    const backend = path.join(folder, process.platform === 'darwin' ? 'Contents/Resources' : 'resources', 'backend');
    Object.assign(this, { executable, data, folder, backend });
  }

  async launch(...args) {
    fs.rmSync(path.join(this.data, 'DevToolsActivePort'), { force: true });
    this.process = spawn(this.executable, [`--user-data-dir=${this.data}`, '--remote-debugging-port=0', ...args], { stdio: 'ignore' });
    this.exited = new Promise(resolve => this.process.once('exit', resolve));
    return this.attach();
  }

  // Also finds a copy that an installer started, as long as it got the same arguments.
  async attach() {
    const file = path.join(this.data, 'DevToolsActivePort');
    const port = await until('the app opens its debugging port', () => { try { return fs.readFileSync(file, 'utf8').split('\n')[0]; } catch { return null; } });
    this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    this.page = await until('the window appears', () => this.browser.contexts()[0]?.pages()[0]);
    return this.page;
  }

  ready() { return until('the assistant is shown', () => /^http:\/\/127\.0\.0\.1:\d+\//.test(this.page.url()), 180_000); }
  log() { return fs.readFileSync(path.join(this.data, 'logs/app.log'), 'utf8'); }
  settings() { return JSON.parse(fs.readFileSync(path.join(this.data, 'settings.json'), 'utf8')); }

  // The close button on Windows. Elsewhere it is the system's request to quit, because closing the
  // window on macOS keeps the app open.
  async close() {
    if (process.platform === 'win32') closeWindow(this.process.pid);
    else this.process.kill('SIGTERM');
    try { await within(60_000, this.exited, 'The app did not quit.'); } catch (error) {
      console.log(this.log().split('\n').slice(-12).join('\n'));
      throw error;
    }
  }
}
