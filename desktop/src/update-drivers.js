// The ways to install an update. Each driver has a `kind`:
//   'install': download(release, onProgress), install({restart}) and optionally discard()
//   'link':    open(release), for a copy that cannot replace itself
// install() runs after the backend has stopped; the app then quits, or waits `settle` milliseconds
// for the installer to end it. An 'install' driver may add accepts(release) to hand single releases to open(release) instead.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
export const NOT_YET = 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'; // electron-updater's own code for this.

// Windows (NSIS) and Linux (AppImage, deb, rpm).
export function electronUpdater(autoUpdater, log) {
  Object.assign(autoUpdater, {
    autoDownload: false, // updates.js decides when to download and when to install.
    autoInstallOnAppQuit: false,
    allowPrerelease: true, // releases.js already applied the channel.
    allowDowngrade: false,
    disableWebInstaller: true,
    logger: { info: log, warn: log, error: log, debug: () => {} },
  });
  autoUpdater.on('error', () => {}); // The promises below carry the same errors.
  return {
    kind: 'install',
    async download(release, onProgress) {
      const progress = event => onProgress(event.percent);
      // GitHub's file storage does not answer requests for several ranges at once.
      autoUpdater.setFeedURL({ provider: 'generic', url: release.base, useMultipleRangeRequest: false });
      const found = await autoUpdater.checkForUpdates();
      if (found?.updateInfo.version !== release.version) throw new Error('The release does not match its update file.');
      // A staged rollout has not reached this computer.
      if (!found.isUpdateAvailable) throw Object.assign(new Error('The update is not offered to this computer yet.'), { code: NOT_YET });
      autoUpdater.on('download-progress', progress);
      try { await autoUpdater.downloadUpdate(); } finally { autoUpdater.off('download-progress', progress); }
    },
    install({ restart }) {
      let failure = null;
      const failed = error => { failure = error; };
      autoUpdater.on('error', failed);
      // An owner who asked for a restart sees the Windows installer's progress, which takes about a
      // minute. On quitting it works unseen.
      const silent = process.platform !== 'win32' || !restart;
      autoUpdater.quitAndInstall(silent, restart);
      autoUpdater.off('error', failed);
      if (failure) throw failure;
    },
  };
}

// macOS through Sparkle, which checks our own EdDSA signature instead of an Apple certificate.
export function sparkle(bridge, open, log) {
  return {
    ...link(open),
    kind: 'install',
    accepts: release => Boolean(release.appcast), // Absent when a release was published without the signing key.
    download(release, onProgress) {
      return new Promise((resolve, reject) => {
        bridge.setEventHandler(event => {
          if (event.type === 'download-progress') onProgress(event.phase === 'apply' ? 100 : event.percent ?? 0);
          else if (event.type === 'update-downloaded') resolve();
          else if (event.type === 'update-not-available') reject(new Error('Sparkle did not accept this release.'));
          else if (event.type === 'error') reject(new Error(event.message));
          else log(`Sparkle: ${event.type} ${event.version ?? ''}`);
        });
        if (!bridge.init({ appcastUrl: release.appcast })) throw new Error('Sparkle could not start.');
        bridge.setAutomaticChecks(false); // updates.js decides when to check.
        bridge.checkForUpdates();
      });
    },
    settle: { restart: 20_000, quit: 1_000 },
    install({ restart }) { restart ? bridge.installUpdateNow() : bridge.installUpdateOnQuit(); },
    discard() { bridge.discardDownloadedUpdate(); },
  };
}

export const link = open => ({ kind: 'link', open: release => open(release.page) });

function loadSparkle(resources, log) {
  const methods = ['init', 'checkForUpdates', 'installUpdateNow', 'installUpdateOnQuit', 'discardDownloadedUpdate', 'setAutomaticChecks', 'setEventHandler'];
  try {
    const bridge = require(path.join(resources, 'sparkle_bridge.node'));
    if (methods.every(name => typeof bridge[name] === 'function')) return bridge;
    log('The Sparkle bridge has unexpected exports.');
  } catch (error) { log(`Sparkle is not available: ${error.message}`); }
  return null;
}

/**
 * Pick the driver for this copy of the app, or null when it cannot be updated at all.
 * `packageType` is 'nsis', 'appimage', 'deb', 'rpm' or null.
 */
export function chooseDriver({ packaged, platform, resources, packageType, sparkleKey, openLink, log }) {
  if (!packaged) return null;
  if (platform === 'darwin') {
    // The key is only in builds whose releases are signed for Sparkle.
    const bridge = sparkleKey ? loadSparkle(resources, log) : null;
    return bridge ? sparkle(bridge, openLink, log) : link(openLink);
  }
  if (!packageType) return null;
  return electronUpdater(require('electron-updater').autoUpdater, log);
}

// How this copy was installed. An unpacked folder or archive has no installer to update it.
export function packageType({ platform, resources, executable, env = process.env }) {
  const exists = file => fs.existsSync(file);
  if (platform === 'win32') {
    const folder = path.dirname(executable);
    return fs.readdirSync(folder).some(name => /^Uninstall .*\.exe$/i.test(name)) ? 'nsis' : null;
  }
  if (platform === 'linux') {
    if (env.APPIMAGE) return 'appimage';
    const marker = path.join(resources, 'package-type');
    return exists(marker) ? fs.readFileSync(marker, 'utf8').trim() : null;
  }
  return null;
}
