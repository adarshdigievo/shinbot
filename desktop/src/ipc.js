// Answers the preload script. Every message is refused unless it comes from the top frame of the
// ShinBot server this app is connected to, or from one of the app's own pages.
import { ipcMain } from 'electron';
import { PAGES_ORIGIN } from './pages.js';

export function senderKind(frame, serverOrigin) {
  if (!frame || frame.parent) return null;
  if (frame.origin === PAGES_ORIGIN) return 'page';
  return serverOrigin && frame.origin === serverOrigin ? 'server' : null;
}

/**
 * @param {object} app
 * @param {() => string|null} app.serverOrigin
 * @param {() => object} app.info
 * @param {Record<string, Function>} app.shared handlers for the server's pages and our own
 * @param {Record<string, Function>} app.pages handlers for our own pages only
 */
export function registerIpc({ serverOrigin, info, shared, pages }) {
  ipcMain.on('shinbot:info', event => {
    const kind = senderKind(event.senderFrame, serverOrigin());
    event.returnValue = kind && { ...info(), page: kind === 'page' };
  });
  const handle = (name, handler, allowed) => ipcMain.handle(`shinbot:${name}`, (event, ...args) => {
    if (!allowed.includes(senderKind(event.senderFrame, serverOrigin()))) throw new Error('This page may not use the ShinBot app.');
    return handler(...args);
  });
  for (const [name, handler] of Object.entries(shared)) handle(name, handler, ['server', 'page']);
  for (const [name, handler] of Object.entries(pages)) handle(name, handler, ['page']);
}
