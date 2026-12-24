// The application menu (its shortcuts also work on Windows, where the menu itself is hidden) and the tray.
import path from 'node:path';
import { Menu, Tray, app, nativeImage } from 'electron';

const ASSETS = path.join(import.meta.dirname, '../assets');
const mac = process.platform === 'darwin';

const keepRunning = ({ closeToTray, setCloseToTray }) =>
  ({ label: 'Keep Running When Closed', type: 'checkbox', checked: closeToTray, click: item => setCloseToTray(item.checked) });

/**
 * @param {object} actions open, reload, checkForUpdates, chooseServer, openLogs, quit
 * @param {{closeToTray: boolean, setCloseToTray: (on: boolean) => void}} options
 */
export function applicationMenu(actions, options) {
  // macOS apps stay open without a window anyway, so only the others get the choice.
  const background = keepRunning(options);
  const updates = { label: 'Check for Updates…', click: actions.checkForUpdates };
  const quit = { label: mac ? 'Quit ShinBot' : 'Quit', accelerator: 'CmdOrCtrl+Q', click: actions.quit };
  const server = [{ label: 'Connect to a Server…', click: actions.chooseServer }, { label: 'Open Logs', click: actions.openLogs }];
  const separator = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: 'ShinBot', submenu: [{ role: 'about' }, updates, separator, { role: 'services' }, separator, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, separator, quit] }] : []),
    { label: 'File', submenu: mac ? [...server, separator, { role: 'close' }] : [...server, separator, background, updates, separator, quit] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: actions.reload }, separator,
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, separator, { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
    ] },
    { role: 'windowMenu' },
  ]));
}

export function createTray(actions, options) {
  const icon = nativeImage.createFromPath(path.join(ASSETS, mac ? 'trayTemplate.png' : 'tray.png'));
  const tray = new Tray(icon);
  const update = ({ closeToTray, waiting = 0 }) => {
    tray.setToolTip(waiting ? `ShinBot: ${waiting} waiting for you` : 'ShinBot');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open ShinBot', click: actions.open },
      { type: 'separator' },
      ...(mac ? [] : [keepRunning({ closeToTray, setCloseToTray: options.setCloseToTray })]),
      { label: 'Connect to a Server…', click: actions.chooseServer },
      { label: 'Check for Updates…', click: actions.checkForUpdates },
      { type: 'separator' },
      { label: 'Quit', click: actions.quit },
    ]));
  };
  tray.on('click', () => { if (!mac) actions.open(); });
  return { update, destroy: () => tray.destroy() };
}

export const badgeIcon = () => nativeImage.createFromPath(path.join(ASSETS, 'badge.png'));
