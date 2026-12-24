// The app's own settings. The assistant's data belongs to the backend and is not kept here.
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['automatic', 'ask', 'off'];
export const CHANNELS = ['stable', 'preview'];

function defaults({ mode = 'automatic', channel = 'stable' } = {}) {
  return {
    server: null, // null runs the bundled backend; otherwise the origin of an existing server.
    closeToTray: false,
    updates: { mode, channel, checkedAt: null },
    window: { width: 1280, height: 840, x: null, y: null, maximized: false, color: null },
    ports: {}, // Kept so the origin, and everything the page stores for it, stays the same.
    backend: { good: null, pending: null }, // See backup.js.
  };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Take only known keys of the right type, so a damaged or newer file cannot break the start.
function merge(base, saved) {
  const result = { ...base };
  if (!isObject(saved)) return result;
  for (const [key, value] of Object.entries(base)) {
    if (!(key in saved)) continue;
    if (key === 'ports') result.ports = Object.fromEntries(Object.entries(isObject(saved.ports) ? saved.ports : {}).filter(([, port]) => Number.isInteger(port) && port > 1023 && port < 65536));
    else if (isObject(value)) result[key] = merge(value, saved[key]);
    else if (value === null || saved[key] === null || typeof saved[key] === typeof value) result[key] = saved[key];
  }
  return result;
}

export class Settings {
  constructor(file, initial) {
    this.file = file;
    const base = defaults(initial);
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* First start, or an unreadable file. */ }
    this.values = merge(base, saved);
    if (!MODES.includes(this.values.updates.mode)) this.values.updates.mode = base.updates.mode;
    if (!CHANNELS.includes(this.values.updates.channel)) this.values.updates.channel = base.updates.channel;
    if (this.values.server !== null) {
      try { this.values.server = serverOrigin(this.values.server); } catch { this.values.server = null; }
    }
  }

  get(key) { return this.values[key]; }

  // Objects are merged one level deep: set('updates', {mode}) keeps the channel.
  set(key, value) {
    this.values[key] = isObject(value) && isObject(this.values[key]) ? { ...this.values[key], ...value } : value;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.values, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}

// A password must not cross the internet in clear text, so plain HTTP is only for private networks.
function isPrivate(host) {
  if (host === 'localhost' || host === '[::1]' || !host.includes('.') && !host.startsWith('[')) return true;
  if (/\.(local|lan|internal|home\.arpa|localhost)$/.test(host)) return true;
  if (/^\[f[cd]/.test(host)) return true;
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || a === 192 && b === 168 || a === 172 && b >= 16 && b < 32 || a === 100 && b >= 64 && b < 128;
}

// Turn what a person types into the exact origin the window may load.
export function serverOrigin(input) {
  const text = String(input ?? '').trim();
  if (!text) throw new Error('Enter the address of your ShinBot server.');
  const typed = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url;
  try { url = new URL(typed ? text : `https://${text}`); } catch { throw new Error('That address is not valid.'); }
  if (!typed && isPrivate(url.hostname)) url = new URL(`http://${text}`);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use an address that starts with https:// or http://.');
  if (url.username || url.password) throw new Error('Leave the user name and password out of the address.');
  if (url.protocol === 'http:' && !isPrivate(url.hostname)) throw new Error('Use https:// for a server on the internet, so your password stays private.');
  return url.origin;
}
