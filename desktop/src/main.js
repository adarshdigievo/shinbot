// Brings the parts together: one window, either on the bundled backend or on a server elsewhere.
import fs from 'node:fs';
import path from 'node:path';
import { Notification, app, dialog, session, shell } from 'electron';
import { Backend, readBackend } from './backend.js';
import { Backups, INSTALL, afterStart, beforeStart } from './backup.js';
import { Settings, serverOrigin } from './config.js';
import { registerIpc } from './ipc.js';
import { applicationMenu, badgeIcon, createTray } from './menu.js';
import { closeNetwork, disableNamePrefetch, openNetwork, outside } from './network.js';
import { pageUrl, registerScheme, servePages } from './pages.js';
import { chooseRelease, fetchReleases } from './releases.js';
import { realFolder } from './system.js';
import { chooseDriver, packageType } from './update-drivers.js';
import { packedFolder, unpackBackend } from './unpack.js';
import { Updates } from './updates.js';
import { createWindow } from './window.js';

const { shinbot: product } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const { platform, arch } = process;
const version = app.getVersion();
const DAY = 86_400_000;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

app.enableSandbox();
registerScheme();
disableNamePrefetch();
if (platform === 'win32') app.setAppUserModelId(product.appId);
// A development copy must not open the installed app's data. Only the builds of the update test
// carry a folder of their own.
const chosen = app.commandLine.getSwitchValue('user-data-dir') || product.data;
if (chosen) app.setPath('userData', path.resolve(chosen));
else if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'ShinBot Dev'));
app.setPath('userData', realFolder(app.getPath('userData')));
if (process.env.LOCALAPPDATA) process.env.LOCALAPPDATA = realFolder(process.env.LOCALAPPDATA); // Where the updater downloads.

const folder = name => path.join(app.getPath('userData'), name);
const logs = folder('logs');
const resources = app.isPackaged ? path.join(realFolder(process.resourcesPath), 'backend') : path.join(import.meta.dirname, '../backend', `${platform}-${arch}`);
const packed = readBackend(packedFolder(resources)); // Present until the first start has unpacked it.
const bundled = packed ?? readBackend(resources);
// The backend's identity with the version that the owner knows, the one on the download page.
const current = bundled && { id: bundled.id, version };

let settings, window, tray, updates, driver;
let backend = null; // Running or starting, only when this computer is the server.
let stopped = Promise.resolve(); // Settles when the last backend has ended.
let unpacking = null; // Settles when the backend's files are in place.
let origin = null; // The server the window belongs to.
let page = {}; // What the app's own page shows.
let turn = 0; // Counts attempts to open a server, so a slow one cannot replace a newer one.
let busy = false;
let quitting = false; // The app is stopping its services.
let leaving = false; // They have stopped; windows may close.

const logFile = path.join(logs, 'app.log');
function log(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try { fs.appendFileSync(logFile, line + '\n'); } catch { /* A full disk must not stop the app. */ }
}

const backups = () => new Backups({ data: folder('data'), backups: folder('backups') });

// ---- What the window shows

function showWindow() {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function show(name, state = {}) {
  page = { bundled: Boolean(bundled), server: settings.get('server'), ...state };
  if (window.webContents.getURL() === pageUrl(name)) window.webContents.send('shinbot:page:changed', page);
  else window.loadURL(pageUrl(name)).catch(() => {});
}

async function open() {
  const mine = ++turn;
  busy = false;
  if (settings.get('server')) {
    await stopBackend();
    if (mine !== turn) return;
    origin = settings.get('server');
    show('starting', { title: 'Connecting to ShinBot', message: origin });
    await openNetwork(window.webContents);
    if (mine !== turn) return;
    return load(mine);
  }
  if (!bundled) return show('connect');
  return startBackend(mine);
}

async function load(mine) {
  try {
    await window.loadURL(origin + '/');
  } catch (error) {
    if (mine !== turn || quitting || error.code === 'ERR_ABORTED') return;
    log(`Could not open ${origin}: ${error.code ?? error}`);
    show('failed', { title: 'ShinBot is not answering', message: `Could not open ${origin}. Check that the server is running and that this computer can reach it.` });
  }
}

async function startBackend(mine) {
  await stopBackend();
  if (mine !== turn) return;
  let offer = null;
  show('starting');
  try {
    await closeNetwork(window.webContents, null);
    const { good } = settings.get('backend');
    const updating = good !== null && good.id !== bundled.id;
    if (packed) show('starting', { title: updating ? 'Updating ShinBot' : 'Setting up ShinBot', message: 'This takes about a minute and happens only once.' });
    // Shared with a second attempt, and with quitting: two at once would undo each other's work.
    unpacking ??= unpackBackend(resources).catch(error => { unpacking = null; throw error; });
    await unpacking;
    if (mine !== turn || quitting) return;
    if (updating) show('starting', { title: 'Updating ShinBot', message: 'Keeping a copy of your data first.' });
    offer = await beforeStart({ settings, backups: backups(), current });
    if (mine !== turn || quitting) return;
    show('starting');
    const started = backend = new Backend({ directory: resources, data: folder('data'), logs, ports: settings.get('ports') });
    started.on('log', log);
    started.on('ports', ports => settings.set('ports', ports));
    started.on('failed', error => { if (started === backend && origin === started.origin) fail(error); });
    const slow = setTimeout(() => { if (mine === turn) show('starting', { message: 'This can take a minute the first time.' }); }, 12_000);
    try { await started.start(); } finally { clearTimeout(slow); }
    if (mine !== turn || quitting) return;
    origin = started.origin;
    await closeNetwork(window.webContents, origin);
    await signIn();
    afterStart({ settings, current });
    log(`Backend ${bundled.version} is ready at ${origin}.`);
    started.installBrowser();
    return load(mine);
  } catch (error) {
    if (mine === turn && !quitting) await fail(error, offer);
  }
}

async function fail(error, offer = null) {
  log(`Backend failed: ${error.stack ?? error}`);
  turn++;
  show('failed', { title: 'ShinBot did not start', message: error.message, detail: error.service ? backend?.tail(error.service) : '', backup: offer?.from });
  await stopBackend();
}

// Also waits for an earlier stop, so two backends never share the data folder.
function stopBackend() {
  if (backend) stopped = backend.stop();
  backend = null;
  origin = null;
  return stopped;
}

// The bundled backend has no password. It gives this window a session in exchange for a secret that
// only this launch of the app knows.
async function signIn() {
  const response = await session.defaultSession.fetch(`${origin}/auth/desktop`, {
    method: 'POST',
    credentials: 'include',
    headers: { authorization: `Bearer ${backend.desktopToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  if (!response.ok) throw Object.assign(new Error(`ShinBot could not sign this window in (${response.status}).`), { service: 'control' });
}

async function reload() {
  if (!origin) return open();
  try { if (backend) await signIn(); } catch (error) { log(String(error)); }
  return load(turn);
}

async function connect(address) {
  let found = serverOrigin(address);
  let health;
  try {
    const response = await outside().fetch(`${found}/health`, { signal: AbortSignal.timeout(15_000) });
    health = response.ok ? await response.json() : null;
    found = serverOrigin(new URL(response.url || found).origin); // The server may redirect to HTTPS.
  } catch (error) {
    log(`Could not reach ${found}: ${error}`);
    throw new Error(`Could not reach ${found}. Check the address and that the server is running.`);
  }
  if (health?.ok !== true || typeof health.version !== 'string') throw new Error('There is no ShinBot server at that address.');
  settings.set('server', found);
  open();
}

// ---- Updates

function setUpUpdates() {
  const kind = app.isPackaged ? packageType({ platform, resources: process.resourcesPath, executable: process.execPath }) : null;
  driver = chooseDriver({ packaged: app.isPackaged, platform, resources: process.resourcesPath, packageType: kind, sparkleKey: product.sparkleKey, openLink: url => shell.openExternal(url), log });
  updates = new Updates({
    version, settings, driver, log,
    findRelease: async channel => chooseRelease(await fetchReleases(product.releases, outside().fetch.bind(outside())), { version, platform, arch }, channel, product.downloads),
    checkSpace: () => backups().checkSpace(INSTALL),
    restart: () => quit({ restart: true }),
  });
  let told = null;
  updates.on('change', state => {
    window?.webContents.send('shinbot:updates:changed', state);
    // Automatic says nothing until the owner looks. The others wait for an answer, so ask once.
    const waiting = state.status === 'available' && (state.mode !== 'automatic' || state.manual);
    if (!waiting || told === state.available || !Notification.isSupported()) return;
    told = state.available;
    const notice = new Notification({ title: `ShinBot ${state.available} is available`, body: state.manual ? 'Open ShinBot to download it.' : 'Open ShinBot to update.' });
    notice.on('click', () => { showWindow(); offerUpdate(); });
    notice.show();
  });
  updates.start();
  return kind;
}

// The page has its own update controls. This is for the menu, and for servers with an older page.
async function offerUpdate() {
  const { status, available, error, manual, notes } = updates.state;
  const say = (message, detail, ...buttons) => dialog.showMessageBox(window, { type: 'info', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
  if (status === 'unsupported') return say('This copy of ShinBot cannot update itself.', 'Install it from the download page to get updates.', 'OK');
  if (error) return say('ShinBot could not update.', error, 'OK');
  if (status === 'downloading') return say(`Downloading ShinBot ${available}.`, 'It installs when you quit.', 'OK');
  if (status === 'available' || status === 'ready') {
    const action = manual ? 'Open Download Page' : status === 'ready' ? 'Restart Now' : 'Download';
    const { response } = await say(`ShinBot ${available} is ${status === 'ready' ? 'ready to install' : 'available'}.`, notes?.slice(0, 600) ?? '', action, 'Later');
    if (response === 0) updates.install();
    return;
  }
  return say('ShinBot is up to date.', `Version ${version}`, 'OK');
}

// ---- Leaving

async function quit({ restart = false } = {}) {
  if (quitting) return;
  if (busy && !restart) {
    const { response } = await dialog.showMessageBox(window, { type: 'question', message: 'A bot is still working.', detail: 'If you quit, its work pauses until you open ShinBot again.', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 });
    if (response !== 0 || quitting) return;
  }
  quitting = true;
  turn++;
  updates.close();
  window.hide();
  show('starting', { title: 'Closing ShinBot' }); // Ends the page's open connections, which the server waits for.
  const install = restart || await updates.installsOnQuit();
  tray.destroy();
  await stopBackend();
  await unpacking?.catch(() => {});
  leaving = true;
  if (install) {
    log(`Installing ShinBot ${updates.state.available}.`);
    app.releaseSingleInstanceLock(); // The new version may start before this one has gone.
    try {
      driver.install({ restart });
      await pause(driver.settle?.[restart ? 'restart' : 'quit'] ?? 0);
    } catch (error) {
      log(`The update did not install: ${error.stack ?? error}`);
      if (restart) app.relaunch();
    }
  }
  app.quit();
}

function setCloseToTray(on) {
  settings.set('closeToTray', on);
  tray.update({ closeToTray: on });
  applicationMenu(actions, { closeToTray: on, setCloseToTray });
}

const actions = {
  open: showWindow,
  reload,
  quit: () => quit(),
  openLogs: () => { fs.mkdirSync(logs, { recursive: true }); return shell.openPath(logs); },
  chooseServer: () => { showWindow(); show('connect'); },
  checkForUpdates: async () => { showWindow(); await updates.check(); await offerUpdate(); },
};

// ---- What pages may ask for

function setBadge(value) {
  const count = Number.isInteger(value) && value > 0 ? Math.min(value, 9999) : 0;
  if (platform === 'win32') window.setOverlayIcon(count ? badgeIcon() : null, count ? `${count} waiting` : '');
  else app.setBadgeCount(count);
  tray.update({ closeToTray: settings.get('closeToTray'), waiting: count });
}

function setBusy(value) {
  busy = value === true;
  updates.setBusy(busy);
}

registerIpc({
  serverOrigin: () => origin,
  info: () => ({ version, platform, mode: settings.get('server') ? 'remote' : 'local' }),
  shared: {
    'updates:get': () => updates.state,
    'updates:setMode': mode => updates.setMode(mode),
    'updates:setChannel': channel => updates.setChannel(channel),
    'updates:check': () => updates.check(),
    'updates:install': () => updates.install(),
    'connection:get': () => ({ mode: settings.get('server') ? 'remote' : 'local', url: origin, bundled: Boolean(bundled) }),
    'connection:choose': actions.chooseServer,
    openLogs: async () => { await actions.openLogs(); },
    showWindow,
    setBadge,
    setBusy,
  },
  pages: {
    'page:get': () => page,
    'page:retry': () => { open(); },
    'page:connect': connect,
    'page:useThisComputer': () => { settings.set('server', null); open(); },
    'page:restoreBackup': async () => {
      const { pending } = settings.get('backend');
      if (!pending) throw new Error('There is no backup to restore.');
      await stopBackend();
      await backups().restore(pending.backup);
      log(`Restored the backup ${pending.backup}.`);
      open();
    },
  },
});

// ---- Start

function start() {
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  fs.mkdirSync(folder('data'), { recursive: true, mode: 0o700 });
  if (fs.statSync(logFile, { throwIfNoEntry: false })?.size > 5_000_000) fs.renameSync(logFile, path.join(logs, 'app.1.log'));
  // Until there is a stable release, a preview build has to follow previews to get any update.
  const linuxPackage = platform === 'linux' && app.isPackaged && ['deb', 'rpm'].includes(packageType({ platform, resources: process.resourcesPath, executable: process.execPath }));
  settings = new Settings(folder('settings.json'), { mode: linuxPackage ? 'ask' : 'automatic', channel: version.includes('-') ? 'preview' : 'stable' });
  servePages(session.defaultSession);
  window = createWindow({ settings, serverOrigin: () => origin });
  tray = createTray(actions, { setCloseToTray });
  setCloseToTray(settings.get('closeToTray'));
  const installed = setUpUpdates();
  log(`ShinBot ${version} started on ${platform} ${arch} (${installed ?? 'not installed'}), backend ${bundled?.version ?? 'not bundled'}.`);

  window.on('close', event => {
    if (leaving) return;
    event.preventDefault();
    if (platform === 'darwin' || settings.get('closeToTray')) window.hide();
    else quit();
  });
  window.on('session-end', () => { quitting = true; backend?.stop(); }); // Windows is shutting down.
  // A page that goes away can no longer say that its bots have finished.
  window.webContents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) { setBusy(false); setBadge(0); } });
  window.webContents.on('render-process-gone', (event, { reason }) => {
    log(`The page stopped (${reason}).`);
    if (reason !== 'clean-exit' && !quitting) reload();
  });
  setInterval(() => { if (backend && origin) signIn().catch(error => log(String(error))); }, DAY).unref();
  offerMove().catch(error => log(`Could not move to Applications: ${error}`)).then(() => { if (!quitting) open(); });
}

// Asks before the services start, because moving starts the app again.
async function offerMove() {
  // Sparkle cannot replace an app that macOS runs from a disk image or a quarantined folder.
  if (platform !== 'darwin' || !app.isPackaged || app.isInApplicationsFolder()) return;
  show('starting');
  // The question belongs to the window. On macOS one without a window stops the whole app until it is
  // answered, and then nothing can quit it.
  if (!window.isVisible()) await new Promise(resolve => window.once('show', resolve));
  const { response } = await dialog.showMessageBox(window, { type: 'question', message: 'Move ShinBot to Applications?', detail: 'ShinBot can only update itself from the Applications folder.', buttons: ['Move', 'Not Now'], defaultId: 0, cancelId: 1 });
  if (response === 0 && !quitting) app.moveToApplicationsFolder();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window && !quitting) showWindow(); });
  app.on('activate', () => { if (window && !quitting) showWindow(); });
  app.on('window-all-closed', () => {}); // Quitting goes through quit(), which stops the services first.
  // Before there is a window, nothing has started that quit() would have to stop.
  app.on('before-quit', event => { if (window && !leaving) { event.preventDefault(); quit(); } });
  // Not a top-level await: Electron is ready only after this module has loaded.
  app.whenReady().then(start).catch(error => {
    // Without a window nobody would know that the app is running.
    dialog.showErrorBox('ShinBot could not start', String(error?.message ?? error));
    app.exit(1);
  });
}
