import { compareVersions } from '@senda/protocol';

// Which side is behind: the local server (the user updates it) or the extension (the browser updates it).
export function outdatedSide(server: string, extension: string): 'server' | 'extension' | undefined {
  if (!server) return undefined;
  const diff = compareVersions(server, extension);
  return diff < 0 ? 'server' : diff > 0 ? 'extension' : undefined;
}
