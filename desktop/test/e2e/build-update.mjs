// Builds two Windows installers for update.mjs: the same app as two versions with two backends.
// They have their own name, so they never touch an installed ShinBot.
import fs from 'node:fs';
import path from 'node:path';
import { Arch, Platform, build } from 'electron-builder';
import config from '../../electron-builder.config.mjs';

export const FEED_PORT = 47613;
export const NAME = 'ShinBot Update Test';
export const VERSIONS = ['0.9.0-alpha.1', '0.9.0-alpha.2'];
export const OUTPUT = path.resolve(import.meta.dirname, '../../dist/update-test');
// Built into the app, because an installer starts the new version without our arguments.
export const DATA = path.join(OUTPUT, 'data');

if (process.argv[1] === import.meta.filename) {
  const staged = path.resolve(import.meta.dirname, '../../backend/win32-x64-packed');
  for (const version of VERSIONS) {
    const output = path.join(OUTPUT, version);
    const identity = path.join(OUTPUT, 'identity', version);
    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(identity, { recursive: true });
    const backend = JSON.parse(fs.readFileSync(path.join(staged, 'backend.json'), 'utf8'));
    fs.writeFileSync(path.join(identity, 'backend.json'), JSON.stringify({ ...backend, id: `backend-${version}` }));
    const base = structuredClone(config); // The builder changes the object it is given.
    await build({
      targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
      publish: 'never',
      config: {
        ...base,
        appId: 'dev.shinbot.desktop.updatetest',
        productName: NAME,
        directories: { ...base.directories, output },
        win: { ...base.win, extraResources: [{ from: staged, to: 'backend-packed', filter: ['*.tar'] }, { from: identity, to: 'backend-packed' }] },
        extraMetadata: {
          name: 'shinbot-update-test', productName: NAME, version,
          shinbot: { ...base.extraMetadata.shinbot, appId: 'dev.shinbot.desktop.updatetest', data: DATA, releases: `http://127.0.0.1:${FEED_PORT}/releases`, downloads: `http://127.0.0.1:${FEED_PORT}/download` },
        },
      },
    });
    fs.rmSync(path.join(output, 'win-unpacked'), { recursive: true, force: true });
  }
}
