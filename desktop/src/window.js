// The one window: its place on screen, its title bar and what a page inside it may do.
import path from 'node:path';
import { BrowserWindow, Menu, clipboard, nativeTheme, screen, shell } from 'electron';
import { PAGES_ORIGIN } from './pages.js';

const PRELOAD = path.join(import.meta.dirname, 'preload.cjs');
const BAR = 36;
const PERMISSIONS = new Set(['notifications', 'clipboard-sanitized-write']);

// A page that lays itself out around the window buttons says so with <meta name="shinbot-titlebar">.
// Any other page gets a plain strip above it to drag the window by.
const STRIP = `
  body { padding-top: env(titlebar-area-height, 0px) !important; box-sizing: border-box; }
  body::before { content: ""; position: fixed; inset: 0 0 auto; height: env(titlebar-area-height, 0px); z-index: 2147483647; -webkit-app-region: drag; }
  .layout, .main { height: calc(100dvh - env(titlebar-area-height, 0px)) !important; }
  .login-shell { min-height: calc(100dvh - env(titlebar-area-height, 0px)) !important; }`;

export function originOf(url) {
  try {
    const { origin, protocol, host } = new URL(url);
    return origin === 'null' ? `${protocol}//${host}` : origin; // Node does not know our own scheme.
  } catch { return null; }
}

// Links leave the app through the system browser, and only when they are ordinary links.
export function openExternal(url) {
  try { if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch { /* Not a link. */ }
}

// Black or white, whichever reads better on the page's own colour.
function contrast(color) {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#111a2c' : '#f2f5f9';
}

// The saved place, unless that screen is gone.
function visible({ x, y, width, height }) {
  if (x === null || y === null) return {};
  const { workArea } = screen.getDisplayMatching({ x, y, width, height });
  const shown = x < workArea.x + workArea.width - 80 && x + width > workArea.x + 80 && y >= workArea.y - 8 && y < workArea.y + workArea.height - 40;
  return shown ? { x, y } : {};
}

/**
 * @param {object} options
 * @param {import('./config.js').Settings} options.settings
 * @param {() => string|null} options.serverOrigin
 */
export function createWindow({ settings, serverOrigin }) {
  const saved = settings.get('window');
  const color = saved.color ?? (nativeTheme.shouldUseDarkColors ? '#0b0e13' : '#eff1f5');
  const window = new BrowserWindow({
    width: saved.width, height: saved.height, ...visible(saved),
    minWidth: 420, minHeight: 480, show: false, title: 'ShinBot', backgroundColor: color,
    // Linux keeps its own frame: window buttons differ too much between desktops.
    ...(process.platform === 'win32' && { titleBarStyle: 'hidden', titleBarOverlay: { color, symbolColor: contrast(color), height: BAR } }),
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset', titleBarOverlay: { height: BAR } }),
    ...(process.platform === 'linux' && { autoHideMenuBar: true, icon: path.join(import.meta.dirname, '../assets/icon.png') }),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: true },
  });
  if (saved.maximized) window.maximize();
  window.once('ready-to-show', () => window.show());

  rememberPlace(window, settings);
  const { webContents } = window;
  guardNavigation(webContents, serverOrigin);
  guardPermissions(webContents.session, serverOrigin);
  webContents.on('context-menu', (event, params) => contextMenu(webContents, params)?.popup({ window }));

  // The page's <meta name="theme-color"> also colours the title bar, whatever theme it uses.
  webContents.on('did-change-theme-color', (event, value) => {
    if (!/^#[0-9a-f]{6}$/i.test(value ?? '')) return;
    window.setBackgroundColor(value);
    if (process.platform === 'win32') window.setTitleBarOverlay({ color: value, symbolColor: contrast(value), height: BAR });
    if (originOf(webContents.getURL()) !== PAGES_ORIGIN) settings.set('window', { color: value });
  });
  webContents.on('dom-ready', async () => {
    const own = await webContents.executeJavaScript('Boolean(document.querySelector(\'meta[name="shinbot-titlebar"]\'))').catch(() => true);
    if (!own) await webContents.insertCSS(STRIP).catch(() => {});
  });
  return window;
}

function rememberPlace(window, settings) {
  let timer;
  // On a scaled display Windows rounds the size it is given. Saving that would grow the window a
  // little on every start, so only a change made by the owner counts.
  const text = bounds => JSON.stringify(bounds);
  const initial = text(window.getNormalBounds());
  const save = () => {
    clearTimeout(timer);
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const bounds = window.getNormalBounds();
    settings.set('window', { ...(text(bounds) !== initial && bounds), maximized: window.isMaximized() });
  };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) window.on(event, () => { clearTimeout(timer); timer = setTimeout(save, 500); });
  window.on('close', save);
}

function guardNavigation(webContents, serverOrigin) {
  // The app's own pages can do more than a server's page, so only the app opens them (with loadURL,
  // which does not come through here).
  const allowed = url => { const origin = originOf(url); return origin !== null && origin === serverOrigin(); };
  const check = event => {
    if (allowed(event.url)) return;
    event.preventDefault();
    if (event.isMainFrame) openExternal(event.url);
  };
  webContents.on('will-frame-navigate', check);
  webContents.on('will-redirect', check);
  webContents.on('will-attach-webview', event => event.preventDefault());
  webContents.setWindowOpenHandler(({ url }) => {
    // The system browser is not signed in, so the server's own files are saved from here.
    if (originOf(url) === serverOrigin()) webContents.downloadURL(url);
    else openExternal(url);
    return { action: 'deny' };
  });
}

function guardPermissions(session, serverOrigin) {
  const allowed = (permission, origin) => PERMISSIONS.has(permission) && origin !== null && origin === serverOrigin();
  session.setPermissionRequestHandler((contents, permission, callback, details) => callback(details.isMainFrame && allowed(permission, originOf(details.requestingUrl))));
  session.setPermissionCheckHandler((contents, permission, origin) => allowed(permission, originOf(origin)));
  session.setDevicePermissionHandler(() => false);
}

export function contextMenu(webContents, params) {
  const { editFlags, misspelledWord, dictionarySuggestions, linkURL, isEditable, selectionText, mediaType } = params;
  const groups = [];
  if (misspelledWord) {
    groups.push([
      ...(dictionarySuggestions.length
        ? dictionarySuggestions.slice(0, 5).map(label => ({ label, click: () => webContents.replaceMisspelling(label) }))
        : [{ label: 'No suggestions', enabled: false }]),
      { label: 'Add to Dictionary', click: () => webContents.session.addWordToSpellCheckerDictionary(misspelledWord) },
    ]);
  }
  if (/^(https?|mailto):/.test(linkURL)) {
    groups.push([
      { label: 'Open Link in Browser', click: () => openExternal(linkURL) },
      { label: 'Copy Link', click: () => clipboard.writeText(linkURL) },
    ]);
  }
  if (mediaType === 'image') groups.push([{ label: 'Copy Image', click: () => webContents.copyImageAt(params.x, params.y) }]);
  if (isEditable) {
    groups.push([{ role: 'undo', enabled: editFlags.canUndo }, { role: 'redo', enabled: editFlags.canRedo }], [
      { role: 'cut', enabled: editFlags.canCut }, { role: 'copy', enabled: editFlags.canCopy },
      { role: 'paste', enabled: editFlags.canPaste }, { role: 'pasteAndMatchStyle', enabled: editFlags.canPaste }, { role: 'selectAll' },
    ]);
  } else if (selectionText.trim()) groups.push([{ role: 'copy' }, { role: 'selectAll' }]);
  if (!groups.length) return null;
  return Menu.buildFromTemplate(groups.flatMap((group, index) => index ? [{ type: 'separator' }, ...group] : group));
}
