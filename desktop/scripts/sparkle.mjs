// Keys and update feeds for Sparkle, the macOS updater. Runs on any system.
//
//   node scripts/sparkle.mjs keys <file>
//     Writes a new private key to <file> and prints the public key.
//   node scripts/sparkle.mjs appcast --version 0.1.0-alpha.3 --archive ShinBot.zip --url https://... --output appcast-arm64.xml
//     Signs the archive with SPARKLE_ED_PRIVATE_KEY and writes the feed of this one version.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import semver from 'semver';

// The locked Python packages need macOS 15. stage-backend.mjs resolves them for the same version.
export const MINIMUM_MACOS = '15.0';

// macOS and Sparkle compare three whole numbers, so a pre-release gets a patch number below its
// final version: 0.1.0-alpha.3 is 0.1.1003 and 0.1.0 is 0.1.9000.
export function bundleVersion(version) {
  const parsed = semver.parse(version);
  const [stage, number] = parsed?.prerelease ?? [];
  const rank = stage === undefined ? 9000 : { alpha: 1000, beta: 2000, rc: 3000 }[stage] + number;
  if (!parsed || !Number.isInteger(rank) || number >= 1000) throw new Error(`${version} has no macOS version number.`);
  return `${parsed.major}.${parsed.minor}.${parsed.patch * 10_000 + rank}`;
}

// Sparkle keeps the bare 32 bytes of an Ed25519 key in base64. Node wants them in a standard envelope.
const PRIVATE_ENVELOPE = Buffer.from('302e020100300506032b657004220420', 'hex');
const PUBLIC_ENVELOPE = Buffer.from('302a300506032b6570032100', 'hex');
function bare(text, name) {
  const bytes = Buffer.from(text?.trim() ?? '', 'base64');
  if (bytes.length !== 32) throw new Error(`${name} is not a Sparkle key.`);
  return bytes;
}
const privateKey = text => createPrivateKey({ key: Buffer.concat([PRIVATE_ENVELOPE, bare(text, 'The private key')]), format: 'der', type: 'pkcs8' });
const publicKey = text => createPublicKey({ key: Buffer.concat([PUBLIC_ENVELOPE, bare(text, 'The public key')]), format: 'der', type: 'spki' });
const exported = (key, type) => key.export({ format: 'der', type }).subarray(-32).toString('base64');

export function createKeys() {
  const pair = generateKeyPairSync('ed25519');
  return { private: exported(pair.privateKey, 'pkcs8'), public: exported(pair.publicKey, 'spki') };
}

const escape = text => String(text).replace(/[&<>"]/g, character => `&#${character.codePointAt(0)};`);

export function appcast({ version, archive, url, secret, expected, date = new Date() }) {
  const signature = sign(null, archive, privateKey(secret));
  // An app built with another public key would refuse this update, and every later one.
  if (!verify(null, archive, publicKey(expected), signature)) throw new Error('The private and public Sparkle keys do not belong together.');
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>ShinBot</title>
    <item>
      <title>${escape(version)}</title>
      <pubDate>${date.toUTCString()}</pubDate>
      <sparkle:version>${bundleVersion(version)}</sparkle:version>
      <sparkle:shortVersionString>${escape(version)}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>${MINIMUM_MACOS}</sparkle:minimumSystemVersion>
      <enclosure url="${escape(url)}" length="${archive.length}" type="application/octet-stream" sparkle:edSignature="${signature.toString('base64')}"/>
    </item>
  </channel>
</rss>
`;
}

if (process.argv[1] === import.meta.filename) {
  const { positionals: [command, file], values } = parseArgs({
    allowPositionals: true,
    options: { version: { type: 'string' }, archive: { type: 'string' }, url: { type: 'string' }, output: { type: 'string' } },
  });
  if (command === 'keys' && file) {
    const keys = createKeys();
    fs.writeFileSync(file, keys.private, { mode: 0o600, flag: 'wx' }); // Never replaces a key.
    console.log(`Public key: ${keys.public}`);
  } else if (command === 'appcast') {
    fs.writeFileSync(values.output, appcast({
      version: values.version, archive: fs.readFileSync(values.archive), url: values.url,
      secret: process.env.SPARKLE_ED_PRIVATE_KEY, expected: process.env.SPARKLE_ED_PUBLIC_KEY,
    }));
  } else throw new Error('Use "keys <file>" or "appcast --version --archive --url --output".');
}
