// Windows only: the installer carries the backend as a few archives, and the first start after an
// installation unpacks them in place. The installer would copy every file on its own, and a virus
// scanner reads each of the thousands of small ones as it does: minutes instead of seconds, after
// the app has quit and when nobody can see that it is still working.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const IDENTITY = 'backend.json';
const remove = target => fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

export const packedFolder = directory => `${directory}-packed`;

// Windows has shipped this tar since 2018. An earlier one on PATH may not know drive letters.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

function extract(archive, folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(TAR, ['-xf', archive, '-C', folder], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let problem = '';
    child.stderr.on('data', data => { problem = (problem + data).slice(-2000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`ShinBot could not unpack ${path.basename(archive)}. ${problem.trim().split('\n').at(-1)}`)));
  });
}

/**
 * Put the backend at `directory` when its archives are next to it. Safe to repeat after an
 * interruption: the archives stay until the folder is complete.
 */
export async function unpackBackend(directory) {
  const packed = packedFolder(directory), marker = path.join(packed, IDENTITY);
  if (!existsSync(marker)) {
    // The backend is in place. An earlier clean-up may have been cut short.
    if (existsSync(packed) && existsSync(path.join(directory, IDENTITY))) await remove(packed).catch(() => {});
    return;
  }
  const partial = `${directory}.partial`;
  await remove(partial);
  await fs.mkdir(partial);
  const archives = (await fs.readdir(packed)).filter(name => name.endsWith('.tar'));
  await Promise.all(archives.map(name => extract(path.join(packed, name), partial)));
  await fs.copyFile(marker, path.join(partial, IDENTITY));
  await remove(directory);
  await fs.rename(partial, directory);
  // The marker goes first. With only some archives left, the next start would unpack half a backend.
  await remove(marker);
  await remove(packed).catch(() => {}); // Only space: the next start tries again.
}
