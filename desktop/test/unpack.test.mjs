import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packedFolder, unpackBackend } from '../src/unpack.js';

const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

function setUp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinbot-unpack-'));
  const directory = path.join(root, 'backend'), packed = packedFolder(directory), source = path.join(root, 'source');
  fs.mkdirSync(packed);
  for (const [name, text] of [['node/node.exe', 'node'], ['python/a b/ünï.py', 'python']]) {
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    fs.writeFileSync(path.join(source, name), text);
  }
  for (const name of ['node', 'python']) execFileSync(TAR, ['-cf', path.join(packed, `${name}.tar`), '-C', source, name]);
  fs.writeFileSync(path.join(packed, 'backend.json'), '{"id":"new"}');
  return { root, directory, packed };
}

test('the archives replace an older backend and then go away', async () => {
  const { root, directory, packed } = setUp();
  fs.mkdirSync(path.join(directory, 'node'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'node/old'), '');
  fs.mkdirSync(`${directory}.partial/half`, { recursive: true }); // An earlier attempt was interrupted.
  await unpackBackend(directory);
  assert.equal(fs.readFileSync(path.join(directory, 'node/node.exe'), 'utf8'), 'node');
  assert.equal(fs.readFileSync(path.join(directory, 'python/a b/ünï.py'), 'utf8'), 'python');
  assert.equal(fs.readFileSync(path.join(directory, 'backend.json'), 'utf8'), '{"id":"new"}');
  assert.deepEqual(fs.readdirSync(directory).sort(), ['backend.json', 'node', 'python']);
  assert.ok(!fs.existsSync(packed) && !fs.existsSync(`${directory}.partial`));
  await unpackBackend(directory); // Nothing to do on later starts.
  assert.deepEqual(fs.readdirSync(root).sort(), ['backend', 'source']);
});

test('a damaged archive is reported and can be tried again', async () => {
  const { directory, packed } = setUp();
  const good = fs.readFileSync(path.join(packed, 'python.tar'));
  fs.writeFileSync(path.join(packed, 'python.tar'), 'not an archive, and long enough to be looked at'.repeat(50));
  await assert.rejects(unpackBackend(directory), /could not unpack python\.tar/);
  assert.ok(!fs.existsSync(directory));
  fs.writeFileSync(path.join(packed, 'python.tar'), good);
  await unpackBackend(directory);
  assert.ok(fs.existsSync(path.join(directory, 'backend.json')));
});

test('a clean-up that was cut short never replaces the finished backend', async () => {
  const { directory, packed } = setUp();
  await unpackBackend(directory);
  // The app was stopped while it deleted the archives, in every order that can happen.
  for (const left of [['python.tar'], ['node.tar', 'python.tar'], []]) {
    fs.mkdirSync(packed, { recursive: true });
    for (const name of left) fs.writeFileSync(path.join(packed, name), 'half');
    await unpackBackend(directory);
    assert.equal(fs.readFileSync(path.join(directory, 'node/node.exe'), 'utf8'), 'node');
    assert.ok(!fs.existsSync(packed), 'What was left takes space for nothing');
  }
});

test('the marker goes before the archives', async context => {
  const { directory, packed } = setUp();
  const removed = [];
  const { rm } = fs.promises;
  context.mock.method(fs.promises, 'rm', (target, options) => { removed.push([path.basename(target), fs.existsSync(path.join(packed, 'node.tar'))]); return rm(target, options); });
  await unpackBackend(directory);
  assert.deepEqual(removed.slice(-2), [['backend.json', true], ['backend-packed', true]]);
});
