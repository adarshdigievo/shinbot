// Runs the test of the packaged app. On Windows its windows open on a desktop that is never shown, so
// it does not disturb whoever uses the computer. SHINBOT_TEST_VISIBLE=1 shows them, as GitHub does.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const file = name => fileURLToPath(new URL(name, import.meta.url));
const command = [process.execPath, '--test', file('app.mjs')];
const hidden = process.platform === 'win32' && !process.env.CI && !process.env.SHINBOT_TEST_VISIBLE;
const { status, error } = hidden
  ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file('hidden.ps1')], {
    stdio: 'inherit', windowsHide: true, env: { ...process.env, SHINBOT_TEST_HIDDEN: '1', SHINBOT_HIDDEN_COMMAND: command.map(part => `"${part}"`).join(' ') },
  })
  : spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
if (error) throw error;
process.exit(status ?? 1);
