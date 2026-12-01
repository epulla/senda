import { createHash, randomUUID, verify } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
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
  let tempDir: string | undefined;
  try {
    const filePath = opts.filePath ?? process.argv[1];
    if (!filePath || basename(filePath) !== 'senda-mcp.mjs' || process.env.SENDA_NO_UPDATE === '1') return;
    await access(filePath, constants.W_OK);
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
    const lastCheck = state.lastCheck && typeof state.lastCheck === 'object'
      ? (state.lastCheck as Record<string, unknown>)[filePath]
      : undefined;
    if (typeof lastCheck === 'number' && now - lastCheck < 24 * 60 * 60 * 1000) return;
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    try {
      state = JSON.parse(await readFile(statePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (state.autoUpdate === false) return;
    const stateTemp = join(stateDir, `.update-${process.pid}-${randomUUID()}.tmp`);
    try {
      const checks = state.lastCheck && typeof state.lastCheck === 'object' ? state.lastCheck as Record<string, unknown> : {};
      await writeFile(stateTemp, JSON.stringify({ ...state, lastCheck: { ...checks, [filePath]: now } }), {
        mode: 0o600,
        flag: 'wx',
      });
      await chmod(stateTemp, 0o600);
      await rename(stateTemp, statePath);
    } finally {
      await rm(stateTemp, { force: true });
    }
    const fetcher = opts.fetch ?? globalThis.fetch;
    const base = opts.baseUrl ?? process.env.SENDA_UPDATE_URL ?? 'https://github.com/epulla/senda/releases';
    const latest = await fetcher(`${base}/latest`);
    if (!latest.ok) throw new Error(`latest returned ${latest.status}`);
    const tag = new URL(latest.url).pathname.split('/').pop();
    if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('invalid release tag');
    const version = tag.slice(1);
    const diskVersion = (await readFile(filePath, 'utf8')).match(/SERVER_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/)?.[1] ?? opts.currentVersion;
    const baseline = compareVersions(diskVersion, opts.currentVersion) > 0 ? diskVersion : opts.currentVersion;
    if (compareVersions(version, baseline) <= 0) return;
    const [sigResponse, fileResponse] = await Promise.all([
      fetcher(`${base}/download/${tag}/senda-mcp.mjs.sig.json`),
      fetcher(`${base}/download/${tag}/senda-mcp.mjs`),
    ]);
    if (!sigResponse.ok || !fileResponse.ok) throw new Error('release download failed');
    const bytes = Buffer.from(await fileResponse.arrayBuffer());
    if (verifyRelease(bytes, await sigResponse.json(), opts.publicKey) !== version)
      throw new Error('release signature invalid');
    const existing = (await readFile(filePath, 'utf8')).match(/SERVER_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/)?.[1] ?? opts.currentVersion;
    const currentBaseline = compareVersions(existing, opts.currentVersion) > 0 ? existing : opts.currentVersion;
    if (compareVersions(version, currentBaseline) <= 0) return;
    const original = await stat(filePath);
    tempDir = await mkdtemp(join(dirname(filePath), '.senda-update-'));
    const staged = join(tempDir, 'senda-mcp.mjs');
    await writeFile(staged, bytes, { mode: original.mode & 0o777, flag: 'wx' });
    await chmod(staged, original.mode & 0o777);
    let latestState: Record<string, unknown> = {};
    try {
      latestState = JSON.parse(await readFile(statePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (latestState.autoUpdate === false) return;
    const finalDiskVersion = (await readFile(filePath, 'utf8')).match(/SERVER_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/)?.[1] ?? opts.currentVersion;
    const finalBaseline = compareVersions(finalDiskVersion, opts.currentVersion) > 0 ? finalDiskVersion : opts.currentVersion;
    if (compareVersions(version, finalBaseline) <= 0) return;
    await rename(staged, filePath);
  } catch (error) {
    process.stderr.write(`Senda update skipped: ${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
