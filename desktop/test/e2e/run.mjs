// Runs the test of the packaged app. On Windows its windows open on a desktop that is never shown, so
// it does not disturb whoever uses the computer. SHINBOT_TEST_VISIBLE=1 shows them, as GitHub does.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = name => fileURLToPath(new URL(name, import.meta.url));
// Something that a failed test left open must not keep the run alive.
const command = [process.execPath, '--test', '--test-force-exit', file('app.mjs')];
const env = { ...process.env };
let copy = null;
if (process.platform === 'darwin') {
  // Anywhere else the app first asks whether to move itself to Applications, and any folder of that
  // name will do. The real path, because the app and the list of processes both use it.
  const executable = path.resolve(env.SHINBOT_APP ?? ''), bundle = path.resolve(executable, '../../..');
  copy = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'shinbot-installed-'));
  const installed = path.join(copy, 'Applications', path.basename(bundle));
  execFileSync('ditto', [bundle, installed]);
  Object.assign(env, { SHINBOT_APP: path.join(installed, path.relative(bundle, executable)), SHINBOT_APP_ELSEWHERE: executable });
}
const hidden = process.platform === 'win32' && !env.CI && !env.SHINBOT_TEST_VISIBLE;
const { status, error } = hidden
  ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file('hidden.ps1')], {
    stdio: 'inherit', windowsHide: true, env: { ...env, SHINBOT_TEST_HIDDEN: '1', SHINBOT_HIDDEN_COMMAND: command.map(part => `"${part}"`).join(' ') },
  })
  : spawnSync(command[0], command.slice(1), { stdio: 'inherit', env });
if (copy) fs.rmSync(copy, { recursive: true, force: true });
if (error) throw error;
process.exit(status ?? 1);
