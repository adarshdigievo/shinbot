// What the backend uses from this computer: a shell, a browser and a small set of environment variables.
import fs from 'node:fs';
import path from 'node:path';

const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

// Windows environment names ignore case, but only process.env itself does.
function reader(env, platform) {
  if (platform !== 'win32') return name => env[name];
  const upper = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
  return name => upper[name.toUpperCase()];
}

const COMMON = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];
const NEEDED = {
  win32: ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE',
    'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE'],
  posix: ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'XDG_RUNTIME_DIR', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy'],
};

// The user's environment often holds cloud keys and tokens. Pass on only what programs need to run.
export function systemEnvironment(env = process.env, platform = process.platform) {
  const read = reader(env, platform);
  const names = [...COMMON, ...(platform === 'win32' ? NEEDED.win32 : NEEDED.posix)];
  return Object.fromEntries(names.map(name => [name, read(name)]).filter(([, value]) => value));
}

// Git for Windows brings the shell that models write commands for. System32's bash.exe is WSL, a
// different computer as far as files are concerned, so it is never used.
export function findGitBash(env = process.env, platform = process.platform, exists = isFile) {
  if (platform !== 'win32') return null;
  const read = reader(env, platform);
  const roots = [];
  for (const folder of (read('PATH') || '').split(';')) {
    const match = folder.replaceAll('"', '').match(/^(.*\\git(?:\\current)?)\\(?:cmd|bin|usr\\bin|mingw64\\bin)\\?$/i);
    if (match) roots.push(match[1]);
  }
  for (const base of [read('ProgramFiles'), read('ProgramFiles(x86)'), read('LOCALAPPDATA') && path.win32.join(read('LOCALAPPDATA'), 'Programs')]) {
    if (base) roots.push(path.win32.join(base, 'Git'));
  }
  if (read('USERPROFILE')) roots.push(path.win32.join(read('USERPROFILE'), 'scoop', 'apps', 'git', 'current'));
  return roots.map(root => path.win32.join(root, 'bin', 'bash.exe')).find(exists) ?? null;
}

export function findBrowser(env = process.env, platform = process.platform, exists = isFile) {
  const read = reader(env, platform);
  if (platform === 'win32') {
    const bases = [read('ProgramFiles'), read('ProgramFiles(x86)'), read('LOCALAPPDATA')].filter(Boolean);
    const programs = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe'];
    return programs.flatMap(program => bases.map(base => path.win32.join(base, program))).find(exists) ?? null;
  }
  if (platform === 'darwin') {
    const apps = ['Google Chrome', 'Microsoft Edge', 'Chromium'];
    return apps.flatMap(app => ['/Applications', `${read('HOME')}/Applications`].map(base => `${base}/${app}.app/Contents/MacOS/${app}`)).find(exists) ?? null;
  }
  // Snap packages cannot use a profile in the app's folder, and Ubuntu's chromium-browser starts the snap.
  return ['google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'chromium',
    ...(exists('/snap/bin/chromium') ? [] : ['chromium-browser'])].map(name => `/usr/bin/${name}`).find(exists) ?? null;
}

// Programs the assistant's commands can find. The user's own tools come first; the bundled Node and
// Python are only a fallback for computers that have neither.
export function childPath({ env = process.env, platform = process.platform, bash = null, bundled = [] } = {}) {
  const read = reader(env, platform);
  const separator = platform === 'win32' ? ';' : ':';
  const folders = (read('PATH') || '').split(separator);
  if (platform === 'win32') {
    if (bash) folders.push(path.win32.join(bash, '..', '..', 'cmd'));
    if (read('SystemRoot')) folders.push(path.win32.join(read('SystemRoot'), 'System32'));
  } else {
    // An app started from the Dock or a menu does not get the shell's PATH.
    folders.push(`${read('HOME')}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
  }
  return [...new Set([...folders, ...bundled].filter(Boolean))].join(separator);
}

// On Windows, Node cannot rename a file through a link to another drive. That is how people with a
// full C: move AppData, so use the folder that such a link leads to.
export function realFolder(folder) {
  fs.mkdirSync(folder, { recursive: true });
  return fs.realpathSync(folder);
}
