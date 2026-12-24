// A copy of the assistant's data, made before a new backend version opens it for the first time.
//
// The copy is made on the first start after an update and not before the installer runs: nothing
// touches the data in between, it works for every way of updating, and shutdown stays quick.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const KEEP = 3;
const SPARE = 500_000_000; // Room the backend itself needs to work afterwards.
export const INSTALL = 2_000_000_000; // An installer unpacks the new version before it removes the old one.
// The workspace holds the owner's files, which updates do not convert and a restore must not undo.
const FOLDERS = ['control-data', 'runtime-data', 'computer-data', 'browser-data'];
// Browsers rebuild these, and they are most of a profile's size.
const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache',
  'GraphiteDawnCache', 'CacheStorage', 'component_crx_cache', 'extensions_crx_cache', 'Crashpad']);
// Left behind while a browser is open; copying them fails or misleads the next start.
const TRANSIENT = /^(SingletonLock|SingletonCookie|SingletonSocket|lockfile)$/;

const wanted = source => !CACHES.has(path.basename(source)) && !TRANSIENT.test(path.basename(source));
const gigabytes = bytes => (bytes / 1e9).toFixed(1) + ' GB';

async function size(directory) {
  let total = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(directory, entry.name);
    if (!wanted(full)) continue;
    if (entry.isDirectory()) total += await size(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function copyFolders(from, to) {
  for (const name of FOLDERS) {
    const source = path.join(from, name);
    if (!existsSync(source)) continue;
    // Copy-on-write where the file system has it (macOS, Btrfs, XFS): instant and takes no space.
    await fs.cp(source, path.join(to, name), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: wanted, mode: fs.constants.COPYFILE_FICLONE });
  }
}

const remove = target => fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

export class Backups {
  constructor({ data, backups, freeSpace = async folder => { const s = await fs.statfs(folder); return s.bavail * s.bsize; } }) {
    Object.assign(this, { data, backups, freeSpace });
  }

  // Fail before anything changes when a copy, and `spare` bytes for other work, would not fit.
  async checkSpace(spare = SPARE) {
    if (!existsSync(this.data)) return;
    let needed = spare;
    for (const name of FOLDERS) needed += await size(path.join(this.data, name));
    const free = await this.freeSpace(this.data);
    if (free < needed) {
      throw new Error(`There is not enough free disk space to update safely. ShinBot needs ${gigabytes(needed)}, which includes a copy of your data, and ${gigabytes(free)} is free.`);
    }
  }

  async create(version) {
    await this.checkSpace();
    await fs.mkdir(this.backups, { recursive: true, mode: 0o700 });
    const now = new Date();
    const name = `${version}-${now.toISOString().replace(/[-:]|\.\d+Z$/g, '')}`;
    const partial = path.join(this.backups, '.partial');
    await remove(partial);
    await copyFolders(this.data, partial);
    // Written last, so a folder without it is not a complete copy.
    await fs.writeFile(path.join(partial, 'backup.json'), JSON.stringify({ version, createdAt: now.toISOString() }) + '\n');
    await fs.rename(partial, path.join(this.backups, name));
    for (const old of (await this.list()).slice(KEEP)) await remove(path.join(this.backups, old.name));
    return name;
  }

  // Newest first.
  async list() {
    const found = [];
    for (const name of await fs.readdir(this.backups).catch(() => [])) {
      if (name.startsWith('.')) continue;
      try { found.push({ name, ...JSON.parse(await fs.readFile(path.join(this.backups, name, 'backup.json'), 'utf8')) }); } catch { /* Not a backup. */ }
    }
    return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  }

  async has(name) { return (await this.list()).some(backup => backup.name === name); }

  // Set the current data aside, put the copy in its place, and only then delete what it replaced.
  async restore(name) {
    if (!await this.has(name)) throw new Error('That backup is no longer available.');
    const source = path.join(this.backups, name);
    const aside = path.join(this.data, '.replaced');
    await remove(aside);
    await fs.mkdir(aside, { recursive: true });
    const moved = [];
    try {
      for (const folder of FOLDERS) {
        if (!existsSync(path.join(this.data, folder))) continue;
        await fs.rename(path.join(this.data, folder), path.join(aside, folder));
        moved.push(folder);
      }
      await copyFolders(source, this.data);
    } catch (error) {
      for (const folder of FOLDERS) if (moved.includes(folder) || existsSync(path.join(source, folder))) await remove(path.join(this.data, folder));
      for (const folder of moved) await fs.rename(path.join(aside, folder), path.join(this.data, folder));
      throw error;
    }
    await remove(aside);
  }
}

// Decide what to do before starting the bundled backend `current` ({id, version}). Returns the
// backup to offer if this start fails, or null.
export async function beforeStart({ settings, backups, current }) {
  const { good, pending } = settings.get('backend');
  if (!good || good.id === current.id) return null;
  if (pending?.id === current.id && await backups.has(pending.backup)) return pending;
  const next = { id: current.id, from: good.version, backup: await backups.create(good.version) };
  settings.set('backend', { pending: next });
  return next;
}

export function afterStart({ settings, current }) {
  const { good, pending } = settings.get('backend');
  if (good?.id !== current.id || pending) settings.set('backend', { good: { id: current.id, version: current.version }, pending: null });
}
