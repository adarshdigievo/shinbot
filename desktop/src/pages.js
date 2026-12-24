// The app's own pages: starting, failed, connect and move. They have an origin of their own instead of
// file://, so messages from them can be told apart from every other page.
import fs from 'node:fs/promises';
import { protocol } from 'electron';

const SCHEME = 'shinbot-app';
export const PAGES_ORIGIN = `${SCHEME}://local`;
export const pageUrl = name => `${PAGES_ORIGIN}/${name}.html`;

const FILES = {
  'starting.html': 'text/html', 'failed.html': 'text/html', 'connect.html': 'text/html', 'move.html': 'text/html',
  'pages.css': 'text/css', 'pages.js': 'text/javascript', 'mascot.png': 'image/png',
};
const HEADERS = { 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'" };

// Must run before the app is ready.
export const registerScheme = () => protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

export function servePages(session) {
  session.protocol.handle(SCHEME, async request => {
    const { host, pathname } = new URL(request.url);
    const name = pathname.slice(1);
    if (host !== 'local' || !Object.hasOwn(FILES, name)) return new Response('Not found', { status: 404 });
    const folder = name === 'mascot.png' ? '../assets/' : './pages/';
    const body = await fs.readFile(new URL(folder + name, import.meta.url));
    return new Response(body, { headers: { ...HEADERS, 'content-type': FILES[name] } });
  });
}
