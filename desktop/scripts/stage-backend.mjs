// Collect everything the bundled backend needs into desktop/backend/<platform>-<arch>.
//
//   node scripts/stage-backend.mjs [--platform win32|darwin|linux] [--arch x64|arm64]
//
// Windows is x64 only (Windows on ARM runs it) and macOS is Apple silicon only: the locked cryptography
// release has no wheel for the other two.
//
// Needs uv, npm and Node on the build machine. All Python packages come as wheels and the Node
// packages have no build step, so one machine can stage every architecture of its own system.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MINIMUM_MACOS } from './sparkle.mjs';

const DESKTOP = path.resolve(import.meta.dirname, '..');
const ROOT = path.resolve(DESKTOP, '..');
const CACHE = path.resolve(process.env.SHINBOT_STAGE_CACHE || path.join(DESKTOP, '.cache'));

// The versions that CI and the container images use.
const PYTHON = '3.13.12';
const NODE = '22.23.1';
const NODE_SHA256 = {
  'win32-x64': '7df0bc9375723f4a86b3aa1b7cc73342423d9677a8df4538aca31a049e309c29',
  'darwin-arm64': 'fb526811860f81dcac7dd8b2b55eca4accfc5d61c3b7c2508f2639faee8a738d',
  'linux-x64': '9749e988f437343b7fa832c69ded82a312e41a03116d766797ac14f6f9eee578',
  'linux-arm64': '0294e8b915ab75f92c7513d2fcb830ae06e10684e6c603e99a87dbf8835389c1',
};
const UV_PLATFORM = {
  'win32-x64': ['windows-x86_64-none', 'x86_64-pc-windows-msvc'],
  'darwin-arm64': ['macos-aarch64-none', 'aarch64-apple-darwin'],
  'linux-x64': ['linux-x86_64-gnu', 'x86_64-manylinux_2_28'],
  'linux-arm64': ['linux-aarch64-gnu', 'aarch64-manylinux_2_28'],
};

// uv chooses wheels for this version of macOS.
process.env.MACOSX_DEPLOYMENT_TARGET = MINIMUM_MACOS;

const { values } = parseArgs({
  options: {
    platform: { type: 'string', default: process.platform },
    arch: { type: 'string', default: process.arch },
  },
});
const target = `${values.platform}-${values.arch}`;
if (!UV_PLATFORM[target]) throw new Error(`Unsupported target ${target}.`);
const windows = values.platform === 'win32';
const [pythonTarget, wheelPlatform] = UV_PLATFORM[target];

const output = path.join(DESKTOP, 'backend', target);
const work = path.join(CACHE, 'work', target);

function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(' ')}`);
  // npm is a .cmd file on Windows and only starts through a shell. No argument here has spaces.
  const shell = process.platform === 'win32' && command === 'npm';
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: ROOT, shell, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}.`);
  return result.stdout?.toString().trim();
}

// Windows has bsdtar, which also opens zip files. Git Bash may put another tar first on PATH.
const TAR = process.platform === 'win32' ? path.join(process.env.SYSTEMROOT, 'System32', 'tar.exe') : 'tar';
const remove = target => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });

function* walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

function stagePython() {
  // uv verifies the python-build-standalone download against the checksums it ships with.
  const installs = path.join(CACHE, 'python');
  const name = `cpython-${PYTHON}-${pythonTarget}`;
  run('uv', ['python', 'install', '--no-bin', ...(process.platform === 'win32' ? ['--no-registry'] : []),
    '--install-dir', installs, name]);
  const python = path.join(output, 'python');
  copy(path.join(installs, name), python);

  const library = windows ? path.join(python, 'Lib') : path.join(python, 'lib', 'python3.13');
  const packages = path.join(library, 'site-packages');
  // Tests, Tk and build headers are not used by the services. The marker stops the assistant's
  // own shell from installing packages into the app.
  for (const name of ['test', 'idlelib', 'tkinter', 'turtledemo', 'turtle.py', 'lib2to3']) remove(path.join(library, name));
  for (const name of ['include', 'libs', 'tcl', 'share', 'Scripts', 'lib/tcl9', 'lib/tcl9.0', 'lib/tk9.0', 'lib/tcl8',
    'lib/tcl8.6', 'lib/tk8.6', 'lib/itcl4.3.2', 'lib/thread3.0.1', 'lib/pkgconfig']) remove(path.join(python, name));
  for (const file of walk(python)) {
    if (/(^_tkinter|^tcl\d+t?|^tk\d+t?|^libtcl.*|^libtk.*|^_test.*|^_ctypes_test.*|^xxlimited.*)\.(pyd|dll|so|dylib)$|\.pdb$/i.test(path.basename(file))) remove(file);
  }
  remove(packages);
  fs.mkdirSync(packages);
  fs.writeFileSync(path.join(library, 'EXTERNALLY-MANAGED'),
    '[externally-managed]\nError=This Python belongs to the ShinBot app. Create a virtual environment instead.\n');

  const requirements = path.join(work, 'requirements.txt');
  run('uv', ['export', '--frozen', '--quiet', '--no-dev', '--no-emit-project', '--extra', 'computer', '--extra', 'browser',
    '--output-file', requirements]);
  const install = ['pip', 'install', '--quiet', '--target', packages, '--python-version', '3.13',
    '--python-platform', wheelPlatform, '--only-binary', ':all:', '--no-deps', '--link-mode', 'copy'];
  run('uv', [...install, '--require-hashes', '--requirements', requirements]);
  const wheels = path.join(work, 'wheel');
  run('uv', ['build', '--quiet', '--wheel', '--out-dir', wheels]);
  const wheel = fs.readdirSync(wheels).find(name => name.endsWith('.whl'));
  run('uv', [...install, path.join(wheels, wheel)]);
  remove(path.join(packages, 'bin'));
  // An editor, COM bindings and a manual that come with pywin32. MCP uses only its process support.
  for (const name of ['pythonwin', 'win32comext', 'PyWin32.chm', 'win32/Demos', 'win32/test', 'win32com/demos', 'win32com/test', 'win32com/HTML']) remove(path.join(packages, name));
  // Installing thousands of small files is slow on Windows, so leave out what nothing loads.
  for (const file of walk(packages)) {
    if (/\.pyi$|^py\.typed$/.test(path.basename(file)) || /^numpy[\\/](.+[\\/])?tests[\\/]/.test(path.relative(packages, file))) remove(file);
  }

  // Playwright runs on any Node through PLAYWRIGHT_NODEJS_PATH, so its private copy is spare.
  remove(path.join(packages, 'playwright', 'driver', windows ? 'node.exe' : 'node'));

  // Compile now with the target's own magic number (any 3.13 has the same one). Unchecked hashes keep
  // Python from rewriting these files when an installer changes their dates.
  const compiler = process.platform === values.platform && process.arch === values.arch
    ? path.join(python, windows ? 'python.exe' : 'bin/python3.13')
    : run('uv', ['python', 'find', '3.13'], { stdio: ['ignore', 'pipe', 'inherit'] });
  run(compiler, ['-I', '-m', 'compileall', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', library]);
}

async function stageNode() {
  const base = `node-v${NODE}-${values.platform === 'win32' ? 'win' : values.platform}-${values.arch}`;
  const archive = path.join(CACHE, base + (windows ? '.zip' : '.tar.xz'));
  if (!fs.existsSync(archive)) {
    console.log(`Downloading ${path.basename(archive)}`);
    const response = await fetch(`https://nodejs.org/dist/v${NODE}/${path.basename(archive)}`);
    if (!response.ok) throw new Error(`Node download failed: ${response.status}`);
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  }
  const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if (digest !== NODE_SHA256[target]) {
    remove(archive);
    throw new Error(`Checksum mismatch for ${path.basename(archive)}.`);
  }
  run(TAR, ['-xf', archive, '-C', work]);
  const unpacked = path.join(work, base);
  const node = path.join(output, 'node');
  if (windows) {
    fs.mkdirSync(node);
    for (const name of ['node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', 'node_modules', 'LICENSE']) copy(path.join(unpacked, name), path.join(node, name));
    remove(path.join(node, 'node_modules', 'corepack'));
  } else {
    fs.mkdirSync(path.join(node, 'lib/node_modules'), { recursive: true });
    fs.mkdirSync(path.join(node, 'bin'));
    copy(path.join(unpacked, 'lib/node_modules/npm'), path.join(node, 'lib/node_modules/npm'));
    for (const name of ['node', 'npm', 'npx']) copy(path.join(unpacked, 'bin', name), path.join(node, 'bin', name));
    copy(path.join(unpacked, 'LICENSE'), path.join(node, 'LICENSE'));
  }
}

function install(directory, ...args) {
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', `--os=${values.platform}`, `--cpu=${values.arch}`, ...args], { cwd: directory });
}

// Source maps, type declarations and TypeScript sources are a third of the Node packages, and Node
// loads none of them from there.
function slim(directory) {
  for (const file of walk(directory)) if (/\.(map|[cm]?ts|tsbuildinfo)$/.test(file)) remove(file);
}

function stageRuntime() {
  const source = path.join(ROOT, 'runtime');
  const build = path.join(work, 'runtime');
  fs.mkdirSync(build);
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json', 'src']) copy(path.join(source, name), path.join(build, name));
  install(build);
  run('npm', ['run', 'build'], { cwd: build });
  run('npm', ['prune', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', `--os=${values.platform}`, `--cpu=${values.arch}`], { cwd: build });
  const runtime = path.join(output, 'runtime');
  fs.mkdirSync(runtime);
  for (const name of ['package.json', 'dist', 'node_modules']) copy(path.join(build, name), path.join(runtime, name));
  remove(path.join(runtime, 'node_modules', '.bin'));
  slim(path.join(runtime, 'node_modules'));
}

function stageSkills() {
  const skills = path.join(output, 'skills');
  fs.mkdirSync(skills);
  for (const name of ['package.json', 'package-lock.json']) copy(path.join(ROOT, 'computer', name), path.join(skills, name));
  install(skills, '--omit=dev');
  remove(path.join(skills, 'node_modules', '.bin'));
  slim(path.join(skills, 'node_modules'));
}

// The Windows installer carries these archives instead of the files. See src/unpack.js. Updates
// download only the parts of an installer that changed, so what rarely changes has its own archive,
// and equal files give equal archives.
function pack() {
  const packed = `${output}-packed`;
  remove(packed);
  fs.mkdirSync(packed);
  const time = new Date('2020-01-01T00:00:00Z');
  const settle = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) settle(full);
      else fs.utimesSync(full, time, time);
    }
    fs.utimesSync(directory, time, time);
  };
  settle(output);
  const packages = 'python/Lib/site-packages';
  const own = fs.readdirSync(path.join(output, packages)).filter(name => name.startsWith('shinbot')).map(name => `${packages}/${name}`);
  const archives = {
    node: ['node'],
    python: [...own.flatMap(name => ['--exclude', name]), 'python'],
    packages: ['runtime/node_modules', 'skills'],
    app: ['runtime/dist', 'runtime/package.json', ...own],
  };
  for (const [name, contents] of Object.entries(archives)) run(TAR, ['-cf', path.join(packed, `${name}.tar`), '-C', output, ...contents]);
  fs.copyFileSync(path.join(output, 'backend.json'), path.join(packed, 'backend.json'));
}

// Identifies the backend, so the app can tell whether an update replaced it.
function identity() {
  const hash = createHash('sha256').update(`${PYTHON} ${NODE}\n`);
  const inputs = ['uv.lock', 'pyproject.toml', 'runtime/package-lock.json', 'computer/package-lock.json', 'src/shinbot', 'runtime/src'];
  for (const input of inputs) {
    const full = path.join(ROOT, input);
    const files = fs.statSync(full).isDirectory() ? [...walk(full)].filter(file => !file.includes('__pycache__')).sort() : [full];
    for (const file of files) hash.update(path.relative(ROOT, file).replaceAll('\\', '/') + '\0').update(fs.readFileSync(file));
  }
  return hash.digest('hex').slice(0, 16);
}

function sizes() {
  for (const part of fs.readdirSync(output)) {
    const full = path.join(output, part);
    if (!fs.statSync(full).isDirectory()) continue;
    const files = [...walk(full)];
    const bytes = files.reduce((total, file) => total + fs.lstatSync(file).size, 0);
    console.log(`${part.padEnd(8)} ${(bytes / 1e6).toFixed(0).padStart(5)} MB  ${files.length} files`);
  }
}

remove(output);
remove(work);
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(work, { recursive: true });
stagePython();
await stageNode();
stageRuntime();
stageSkills();
const version = fs.readFileSync(path.join(ROOT, 'src/shinbot/__init__.py'), 'utf8').match(/__version__ = "([^"]+)"/)[1];
fs.writeFileSync(path.join(output, 'backend.json'), JSON.stringify({ id: identity(), version, platform: values.platform, arch: values.arch, python: PYTHON, node: NODE }, null, 2) + '\n');
if (windows) pack();
remove(work);
sizes();
