import { createHash, verify } from 'node:crypto';

export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAyhhTNIckxw+aXxuBVRzGfC8Zb2fmo/KkEnpCUf22yeU=
-----END PUBLIC KEY-----`;
const RELEASES = 'https://github.com/epulla/senda/releases';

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
