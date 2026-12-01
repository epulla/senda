import { createHash, verify } from 'node:crypto';
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { compareVersions } from '@senda/protocol';

export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAyhhTNIckxw+aXxuBVRzGfC8Zb2fmo/KkEnpCUf22yeU=
-----END PUBLIC KEY-----`;

export function verifyRelease(file: Buffer, sig: unknown, publicKey = RELEASE_PUBLIC_KEY): string | undefined {
  if (!sig || typeof sig !== 'object') return undefined;
  const value = sig as Record<string, unknown>;
  if (typeof value.version !== 'string' || typeof value.sha256 !== 'string' || typeof value.signature !== 'string') return undefined;
  const sha256 = createHash('sha256').update(file).digest('hex');
  if (sha256 !== value.sha256) return undefined;
  try {
    return verify(null, Buffer.from(`${value.version}:${sha256}`), publicKey, Buffer.from(value.signature, 'base64'))
      ? value.version
      : undefined;
  } catch {
    return undefined;
  }
}

type UpdateOptions = {
  fetch?: typeof globalThis.fetch;
  filePath?: string;
  currentVersion: string;
  baseUrl?: string;
  publicKey?: string;
  stateDir?: string;
  now?: number;
};

export async function selfUpdate(opts: UpdateOptions): Promise<void> {
  let temp: string | undefined;
  try {
    const filePath = opts.filePath ?? process.argv[1];
    if (!filePath || basename(filePath) !== 'senda-mcp.mjs' || process.env.SENDA_NO_UPDATE === '1') return;
    const stateDir = opts.stateDir ?? join(homedir(), '.senda');
    const statePath = join(stateDir, 'update.json');
    let state: Record<string, unknown> = {};
    try {
      state = JSON.parse(await readFile(statePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (state.autoUpdate === false) return;
    const now = opts.now ?? Date.now();
    if (typeof state.lastCheck === 'number' && now - state.lastCheck < 24 * 60 * 60 * 1000) return;
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writeFile(statePath, JSON.stringify({ ...state, lastCheck: now }), { mode: 0o600 });
    const fetcher = opts.fetch ?? globalThis.fetch;
    const base = opts.baseUrl ?? process.env.SENDA_UPDATE_URL ?? 'https://github.com/epulla/senda/releases';
    const latest = await fetcher(`${base}/latest`);
    if (!latest.ok) throw new Error(`latest returned ${latest.status}`);
    const tag = new URL(latest.url).pathname.split('/').pop();
    if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('invalid release tag');
    const version = tag.slice(1);
    if (compareVersions(version, opts.currentVersion) <= 0) return;
    const [sigResponse, fileResponse] = await Promise.all([
      fetcher(`${base}/download/${tag}/senda-mcp.mjs.sig.json`),
      fetcher(`${base}/download/${tag}/senda-mcp.mjs`),
    ]);
    if (!sigResponse.ok || !fileResponse.ok) throw new Error('release download failed');
    const bytes = Buffer.from(await fileResponse.arrayBuffer());
    if (verifyRelease(bytes, await sigResponse.json(), opts.publicKey) !== version)
      throw new Error('release signature invalid');
    const original = await stat(filePath);
    temp = join(dirname(filePath), `.senda-mcp-${process.pid}-${now}.tmp`);
    await writeFile(temp, bytes, { mode: original.mode & 0o777 });
    await chmod(temp, original.mode & 0o777);
    await rename(temp, filePath);
    temp = undefined;
  } catch (error) {
    if (temp) await unlink(temp).catch(() => {});
    process.stderr.write(`Senda update skipped: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
