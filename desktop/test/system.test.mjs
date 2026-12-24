import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { childPath, findBrowser, findGitBash, realFolder, systemEnvironment } from '../src/system.js';

const WINDOWS = { Path: 'C:\\Windows\\System32;D:\\Tools\\Git\\cmd;C:\\Users\\a\\bin', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', USERPROFILE: 'C:\\Users\\a' };
const only = (...files) => file => files.includes(file);

test('only known variables reach the services', () => {
  const secret = { AWS_SECRET_ACCESS_KEY: 'x', OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'x', NODE_OPTIONS: '--inspect', PYTHONPATH: 'x', ELECTRON_RUN_AS_NODE: '1', SHINBOT_FIXTURE_URL: 'x', LD_PRELOAD: 'x', DYLD_INSERT_LIBRARIES: 'x' };
  assert.deepEqual(systemEnvironment({ ...secret, SYSTEMROOT: 'C:\\Windows', TEMP: 'T' }, 'win32'), { SystemRoot: 'C:\\Windows', TEMP: 'T' });
  assert.deepEqual(systemEnvironment({ ...secret, HOME: '/h', LANG: 'C', PATH: '/bin' }, 'linux'), { LANG: 'C', HOME: '/h' });
});

test('Git Bash is found next to git, in the usual folders, and never in System32', () => {
  assert.equal(findGitBash(WINDOWS, 'win32', only('D:\\Tools\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe')), 'D:\\Tools\\Git\\bin\\bash.exe');
  assert.equal(findGitBash(WINDOWS, 'win32', only('C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Windows\\System32\\bash.exe')), 'C:\\Program Files\\Git\\bin\\bash.exe');
  assert.equal(findGitBash(WINDOWS, 'win32', only('C:\\Users\\a\\AppData\\Local\\Programs\\Git\\bin\\bash.exe')), 'C:\\Users\\a\\AppData\\Local\\Programs\\Git\\bin\\bash.exe');
  assert.equal(findGitBash(WINDOWS, 'win32', only('C:\\Windows\\System32\\bash.exe')), null);
  assert.equal(findGitBash({ PATH: '/usr/bin' }, 'linux', () => true), null);
});

test('Chrome is preferred to Edge, and a snap is not used', () => {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(findBrowser(WINDOWS, 'win32', only(edge, chrome)), chrome);
  assert.equal(findBrowser(WINDOWS, 'win32', only(edge)), edge);
  assert.equal(findBrowser({ HOME: '/Users/a' }, 'darwin', only('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(findBrowser({}, 'linux', only('/usr/bin/chromium-browser')), '/usr/bin/chromium-browser');
  assert.equal(findBrowser({}, 'linux', only('/usr/bin/chromium-browser', '/snap/bin/chromium')), null);
});

test("commands find the owner's tools before the bundled ones", () => {
  const windows = childPath({ env: WINDOWS, platform: 'win32', bash: 'E:\\Git\\bin\\bash.exe', bundled: ['R:\\node'] }).split(';');
  assert.deepEqual(windows, ['C:\\Windows\\System32', 'D:\\Tools\\Git\\cmd', 'C:\\Users\\a\\bin', 'E:\\Git\\cmd', 'R:\\node']);
  const mac = childPath({ env: { PATH: '/usr/bin:/bin', HOME: '/Users/a' }, platform: 'darwin', bundled: ['/app/node'] }).split(':');
  assert.deepEqual(mac, ['/usr/bin', '/bin', '/Users/a/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/app/node']);
});

test('a linked data folder is used where it really is', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-link-')));
  fs.mkdirSync(path.join(root, 'elsewhere'));
  fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, 'link'), 'junction');
  assert.equal(realFolder(path.join(root, 'link', 'ShinBot')), path.join(root, 'elsewhere', 'ShinBot'));
});
