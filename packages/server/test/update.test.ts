import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyRelease } from '../src/update.js';

const script = fileURLToPath(new URL('../../../scripts/sign-release.mjs', import.meta.url));

describe('release signatures', () => {
  it('signs and verifies release file with the release script', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'senda-sign-'));
    try {
      const keyPath = join(dir, 'key.pem');
      const output = execFileSync('node', [script, 'keygen'], {
        env: { ...process.env, SENDA_SIGNING_KEY: keyPath },
        encoding: 'utf8',
      });
      const file = join(dir, 'senda-mcp.mjs');
      await writeFile(file, 'release bytes');
      execFileSync('node', [script, 'sign', file, '1.2.3'], {
        env: { ...process.env, SENDA_SIGNING_KEY: keyPath },
      });
      const sig = JSON.parse(await readFile(join(dir, 'senda-mcp.mjs.sig.json'), 'utf8'));
      const publicKey = output.trim();
      expect(verifyRelease(await readFile(file), sig, publicKey)).toBe('1.2.3');
      const wrongKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
      for (const [bytes, altered, key] of [
        [Buffer.from('changed bytes'), sig, publicKey],
        [await readFile(file), { ...sig, version: '1.2.4' }, publicKey],
        [await readFile(file), sig, wrongKey],
      ] as const) expect(verifyRelease(bytes, altered, key)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
