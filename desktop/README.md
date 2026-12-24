# ShinBot desktop

An Electron window around the gateway's own web page. In local mode the app also runs the backend: the gateway, the Computer and Browser services (Python) and the runtime (Node), each on a free port of `127.0.0.1`.

| File | Purpose |
| --- | --- |
| `src/main.js` | Starts, connects and quits; joins the modules below |
| `src/backend.js`, `src/system.js` | Runs the four services with a minimal environment |
| `src/backup.js` | Copies the data before a new backend opens it |
| `src/releases.js`, `src/updates.js`, `src/update-drivers.js` | Which version, when, and how it is installed |
| `src/network.js` | Keeps the window away from everything but the backend in local mode |
| `src/window.js`, `src/menu.js`, `src/pages.js`, `src/pages/` | Window, menus, tray and the three local pages |
| `src/preload.cjs`, `src/ipc.js` | `window.shinbotDesktop` and who may call it |
| `src/unpack.js`, `installer.nsh` | On Windows, the installer carries the backend as archives and the first start unpacks them |
| `scripts/stage-backend.mjs` | Collects Python, Node and all packages into `backend/` |

## Develop

Needs Node 22, npm and [uv](https://docs.astral.sh/uv/).

```sh
cd desktop
npm ci
npm test
npm run stage     # Collect the backend. Repeat it after a change in src/ or runtime/.
npm start         # Uses its own data folder, "ShinBot Dev".
```

Build a package, and test it the way an owner would use it:

```sh
npm run build -- --dir
SHINBOT_APP=dist/win-unpacked/ShinBot.exe npm run test:app
```

On Windows this test uses a desktop that is never shown, so no window appears while you work. Set `SHINBOT_TEST_VISIBLE=1` to watch it, which also tests a real notification.

`npm run build` without `--dir` makes the installers of the current system. To test a real update on Windows, from one installed version to the next, run `node test/e2e/build-update.mjs` and then `npm run test:update`. That test shows windows, because the installer starts the new version through Explorer.

The packaged app ignores Node's debugging options. To look inside, start it with `--remote-debugging-port=9222 --user-data-dir=SOME_FOLDER` and open `chrome://inspect`.

## Release

A published GitHub Release builds and uploads everything. The tag is the version in the form `v0.2.0-alpha.1`, because the updaters compare tags; `scripts/release.py check` prints it as `semver`. The files that announce an update (`latest*.yml`, `appcast-*.xml`) are uploaded after the installers. Leave GitHub's immutable releases off: they refuse files added after publishing.

### Updates on macOS

Without an Apple certificate, macOS updates go through [Sparkle](https://sparkle-project.org), which checks a signature of our own. Create the keys once:

```sh
node scripts/sparkle.mjs keys sparkle-private-key.txt    # Prints the public key.
gh secret set SPARKLE_ED_PRIVATE_KEY < sparkle-private-key.txt
gh variable set SPARKLE_ED_PUBLIC_KEY --body PUBLIC_KEY
```

Store the private key in a password manager and delete the file. An installed app accepts updates only from the key it was built with. If the key is lost, everyone on a Mac has to download the next version by hand.

Without the keys a release still works, and Macs show a link to the new version instead of installing it.
