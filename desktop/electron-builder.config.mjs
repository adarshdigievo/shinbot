// Packages the app for Windows, macOS and Linux. Run scripts/stage-backend.mjs first.
//
// SPARKLE_ED_PUBLIC_KEY turns on macOS auto-update. Without it the app only links to new versions.
import fs from 'node:fs';
import path from 'node:path';
import { MINIMUM_MACOS, bundleVersion } from './scripts/sparkle.mjs';

const { version, shinbot } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'package.json'), 'utf8'));
const sparkleKey = process.env.SPARKLE_ED_PUBLIC_KEY?.trim() || '';
if (sparkleKey && Buffer.from(sparkleKey, 'base64').length !== 32) throw new Error('SPARKLE_ED_PUBLIC_KEY is not a Sparkle public key.');

const backend = { from: 'backend/${platform}-${arch}', to: 'backend', filter: ['**/*'] };
const sparkle = 'node_modules/electron-sparkle-updater/native';

export default {
  appId: shinbot.appId,
  productName: 'ShinBot',
  copyright: 'Copyright © ShinBot contributors',
  artifactName: 'ShinBot-${version}-${arch}.${ext}',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['src/**', 'assets/**', 'package.json'],
  extraMetadata: { shinbot: { ...shinbot, sparkleKey } },
  // GitHub is where releases.js looks. This entry only makes electron-builder write the update files;
  // the release workflow uploads them.
  publish: { provider: 'github', owner: 'adarshdigievo', repo: 'shinbot' },
  npmRebuild: false, // No package here has native code for Electron.
  electronLanguages: ['en-US'], // The app's own menus are in English; pages bring their own language.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
    // Cookie encryption asks macOS for the Keychain after every update of an app without a certificate.
    enableCookieEncryption: false,
  },
  win: {
    target: ['nsis'],
    icon: 'build/icon.ico',
    extraResources: [{ from: 'backend/${platform}-${arch}-packed', to: 'backend-packed' }], // See src/unpack.js.
  },
  nsis: {
    // One click, for this user only: no administrator rights now or for updates.
    oneClick: true,
    perMachine: false,
    buildUniversalInstaller: false,
    differentialPackage: true,
    deleteAppDataOnUninstall: false,
    include: 'installer.nsh',
  },
  mac: {
    target: ['dmg', 'zip'],
    icon: 'build/icon.icns',
    category: 'public.app-category.productivity',
    minimumSystemVersion: MINIMUM_MACOS,
    bundleVersion: bundleVersion(version),
    // Ad-hoc signature: free, enough for Apple silicon and for Sparkle, but not for Gatekeeper.
    identity: '-',
    hardenedRuntime: false,
    gatekeeperAssess: false,
    extraResources: [backend, ...(sparkleKey ? [{ from: `${sparkle}/build/Release/sparkle_bridge.node`, to: 'sparkle_bridge.node' }] : [])],
    ...(sparkleKey && {
      extendInfo: {
        SUPublicEDKey: sparkleKey,
        SUFeedURL: shinbot.releases, // Replaced at run time with the feed of the chosen release.
        SUEnableAutomaticChecks: false,
        SUAutomaticallyUpdate: false,
        SUEnableInstallerLauncherService: false,
        SUDeltaChainHistory: 0,
      },
      extraFiles: [{ from: `${sparkle}/vendor/Sparkle.framework`, to: 'Frameworks/Sparkle.framework' }],
    }),
  },
  dmg: { writeUpdateInfo: false },
  linux: {
    target: ['AppImage', 'deb', 'rpm'],
    icon: 'build/icons',
    category: 'Utility',
    synopsis: 'Self-hosted personal assistant',
    maintainer: 'ShinBot contributors <noreply@github.com>',
    executableName: 'shinbot-desktop',
    extraResources: [backend],
  },
  // The runtime that does not need FUSE 2, which current distributions no longer install.
  toolsets: { appimage: '1.0.3' },
};
