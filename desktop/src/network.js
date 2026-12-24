// What the window can reach. A bot can build pages for the assistant, and they run in a sandbox
// that may not contact anybody. Chromium leaves two ways out of such a sandbox: WebRTC, which
// ignores the page's policy, and looking up the name in a dns-prefetch link. In local mode the
// window needs only its own backend, so everything else is closed here.
import { app, session } from 'electron';

const NOWHERE = 'http://127.0.0.1:1'; // Nothing listens there, so whatever needs this proxy fails.
// On Linux, Chromium downloads the spelling dictionary through the window's session.
const DICTIONARIES = process.platform === 'linux' ? ';https://*.gvt1.com:443' : '';

/** Call before the app is ready. */
export function disableNamePrefetch() { app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false'); }

/** For what the app itself asks other servers. Pages never use it. */
export const outside = () => session.fromPartition('outside');

/** Let the window reach only the backend at `origin` (or nothing, with null). */
export async function closeNetwork(webContents, origin) {
  // Without this WebRTC sends UDP past the proxy. TCP does go through the proxy.
  webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // "<-loopback>" ends the exception that Chromium makes for every local address.
  await webContents.session.setProxy({ mode: 'fixed_servers', proxyRules: NOWHERE, proxyBypassRules: `<-loopback>${origin ? `;${new URL(origin).host}` : ''}${DICTIONARIES}` });
}

/** For a server elsewhere, which may need the owner's proxy to be reached. */
export async function openNetwork(webContents) {
  webContents.setWebRTCIPHandlingPolicy('default');
  await webContents.session.setProxy({ mode: 'system' });
}
