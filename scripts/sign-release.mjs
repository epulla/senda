import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const keyPath = process.env.SENDA_SIGNING_KEY || join(homedir(), '.senda-release', 'signing-key.pem');
const command = process.argv[2];

if (command === 'keygen') {
  await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 });
  try {
    await writeFile(keyPath, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Refusing to overwrite ${keyPath}`);
    throw error;
  }
  await chmod(dirname(keyPath), 0o700);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  await writeFile(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(publicKey.export({ type: 'spki', format: 'pem' }));
} else if (command === 'sign') {
  const file = process.argv[3];
  if (!file) throw new Error('Usage: sign <path-to-senda-mcp.mjs> [version]');
  const packageJson = JSON.parse(await readFile(new URL('../packages/server/package.json', import.meta.url), 'utf8'));
  const version = process.argv[4] || packageJson.version;
  const bytes = await readFile(file);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const signature = sign(null, Buffer.from(`${version}:${sha256}`), await readFile(keyPath)).toString('base64');
  await writeFile(join(dirname(file), 'senda-mcp.mjs.sig.json'), JSON.stringify({ version, sha256, signature }) + '\n');
} else {
  throw new Error('Usage: sign-release.mjs keygen | sign <path-to-senda-mcp.mjs> [version]');
}
