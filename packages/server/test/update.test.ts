import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { selfUpdate, verifyRelease } from '../src/update.js';
import { describe, expect, it } from 'vitest';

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

describe('selfUpdate', () => {
  it('replaces only with a verified newer tagged release and skips invalid or blocked updates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'senda-update-'));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const release = Buffer.from('new release');
    const sha256 = createHash('sha256').update(release).digest('hex');
    const signature = sign(null, Buffer.from(`1.2.3:${sha256}`), privateKey).toString('base64');
    const valid = { version: '1.2.3', sha256, signature };
    const createFetch = (sig: unknown, bytes = release) => async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/latest')) return { ok: true, url: 'https://fake/tag/v1.2.3' } as Response;
      if (url.endsWith('.sig.json')) return Response.json(sig);
      return new Response(bytes);
    };
    const run = async (file: string, options: { fetch?: typeof fetch; version?: string; state?: Record<string, unknown> } = {}) => {
      await writeFile(file, 'old release');
      const stateDir = join(dir, 'state');
      await rm(stateDir, { recursive: true, force: true });
      if (options.state) await writeFile(join(await ensureDir(stateDir), 'update.json'), JSON.stringify(options.state));
      await selfUpdate({
        filePath: file,
        currentVersion: options.version ?? '1.0.0',
        stateDir,
        now: Date.now(),
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        fetch: options.fetch ?? createFetch(valid),
      });
      return readFile(file, 'utf8');
    };
    try {
      const file = join(dir, 'senda-mcp.mjs');
      expect(await run(file)).toBe('new release');
      for (const scenario of [
        { version: '1.2.3' },
        { version: '2.0.0' },
        { fetch: createFetch({ ...valid, version: '1.2.4' }) },
        { fetch: async () => { throw new Error('offline'); } },
        { state: { autoUpdate: false } },
        { state: { lastCheck: { [file]: Date.now() - 1000 } } },
      ]) expect(await run(file, scenario)).toBe('old release');
      const prior = process.env.SENDA_NO_UPDATE;
      process.env.SENDA_NO_UPDATE = '1';
      try {
        expect(await run(file)).toBe('old release');
      } finally {
        if (prior === undefined) delete process.env.SENDA_NO_UPDATE;
        else process.env.SENDA_NO_UPDATE = prior;
      }
      const nonRelease = join(dir, 'index.js');
      expect(await run(nonRelease)).toBe('old release');
      const readonlyDir = join(dir, 'readonly');
      await ensureDir(readonlyDir);
      const readonly = join(readonlyDir, 'senda-mcp.mjs');
      await writeFile(readonly, 'old release');
      await chmod(readonlyDir, 0o555);
      await selfUpdate({
        filePath: readonly,
        currentVersion: '1.0.0',
        stateDir: join(dir, 'readonly-state'),
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        fetch: createFetch(valid),
      });
      expect(await readFile(readonly, 'utf8')).toBe('old release');
      await chmod(readonlyDir, 0o755);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not replace a file whose on-disk version is newer than the signed release', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'senda-disk-version-'));
    try {
      const file = join(dir, 'senda-mcp.mjs');
      await writeFile(file, "const SERVER_VERSION = '1.2.4';");
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const bytes = Buffer.from('older release');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const sig = { version: '1.2.3', sha256, signature: sign(null, Buffer.from(`1.2.3:${sha256}`), privateKey).toString('base64') };
      await selfUpdate({
        filePath: file,
        currentVersion: '1.0.0',
        stateDir: join(dir, 'state'),
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        fetch: async (input) => String(input).endsWith('/latest')
          ? { ok: true, url: 'https://fake/tag/v1.2.3' } as Response
          : String(input).endsWith('.sig.json') ? Response.json(sig) : new Response(bytes),
      });
      expect(await readFile(file, 'utf8')).toBe("const SERVER_VERSION = '1.2.4';");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not replace a read-only target in a writable directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'senda-readonly-file-'));
    try {
      const file = join(dir, 'senda-mcp.mjs');
      await writeFile(file, 'old release');
      await chmod(file, 0o444);
      await selfUpdate({ filePath: file, currentVersion: '1.0.0', stateDir: join(dir, 'state') });
      expect(await readFile(file, 'utf8')).toBe('old release');
    } finally {
      await chmod(join(dir, 'senda-mcp.mjs'), 0o644).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  });
});

async function ensureDir(dir: string) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  return dir;
}
