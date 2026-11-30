import { DEFAULT_PORT } from '@senda/protocol';
import { storage } from 'wxt/utils/storage';
import type { Adapter } from '@senda/adapter-schema';
import type { Language } from '../core/i18n';

export type ConnectionStatus = 'connected' | 'disconnected' | 'invalid_token';
export const tokenItem = storage.defineItem<string>('local:token', { fallback: '' });
export const portItem = storage.defineItem<number>('local:port', { fallback: DEFAULT_PORT });
export const statusItem = storage.defineItem<ConnectionStatus>('session:status', { fallback: 'disconnected' });
// Empty means the detected brand (Chrome, Edge…).
export const browserNameItem = storage.defineItem<string>('local:browserName', { fallback: '' });
// Names of the other browsers connected to the same server; used to warn about duplicate names.
export const otherBrowsersItem = storage.defineItem<string[]>('session:otherBrowsers', { fallback: [] });
// Version of the Senda app (local server) this browser is connected to; empty when unknown.
export const serverVersionItem = storage.defineItem<string>('session:serverVersion', { fallback: '' });
export const instanceIdItem = storage.defineItem<string>('local:instanceId', { init: () => crypto.randomUUID() });
export const adaptersItem = storage.defineItem<
  Record<string, { adapter: Adapter; status: 'active' | 'paused'; installed_at: string }>
>('local:adapters', { fallback: {} });
export const draftsItem = storage.defineItem<
  Record<string, { adapter: Adapter; updated_at: string; pending: boolean; test?: string; source?: Adapter['source'] }>
>('local:drafts', { fallback: {} });
export type ApprovalCard = { id: string; kind: 'generic'|'adapter'; summary: string; host: string; url?: string; tabId?: number; ref?: string; frame?: { frameId: number; documentId?: string }; details?: [string, string][]; source?: string; allowAlways: boolean; created_at: string };
export const approvalsItem = storage.defineItem<Record<string, ApprovalCard & { answer?: 'allow'|'deny'|'always' }>>('session:approvals', { fallback: {} });
export const settingsItem = storage.defineItem<{
  askBefore: 'never' | 'destructive' | 'changes' | 'everything';
  allowedDomains: string[];
  blockedDomains: string[];
  alwaysSites: string[];
  theme?: 'system' | 'light' | 'dark';
  language?: Language;
  setupTab?: 'settings' | 'setup';
}>('local:settings', { fallback: { askBefore: 'destructive', allowedDomains: [], blockedDomains: [], alwaysSites: [] } });
export const activityItem = storage.defineItem<
  Array<{
    at: string;
    kind: 'approval' | 'denied' | 'injection' | 'adapter' | 'panic' | 'tab';
    text: string;
  }>
>('local:activity', { fallback: [] });
export const visitedHostsItem = storage.defineItem<string[]>('session:visitedHosts', { fallback: [] });
export const taintItem = storage.defineItem<string|null>('session:taint', { fallback: null });
// Host of content that looked like a prompt injection; the only thing that brings back cards under "Never ask".
export const suspectItem = storage.defineItem<string|null>('session:suspect', { fallback: null });
export const panicItem = storage.defineItem<number>('session:panic', { fallback: 0 });
// Ref ranges of each frame in the last snapshot of a tab, so a ref command runs in the frame that owns the ref.
// ranges: the ref numbers this frame issued (a scoped read can add more), never reused by another frame.
// generation: the frame's ref numbering these ranges belong to; a command checks the page still has it before acting.
export type RefFrame = { frameId: number; documentId?: string; path: number[]; origin: string; url: string; generation: string; ranges: Array<[number, number]> };
export const refFramesItem = storage.defineItem<Record<number, RefFrame[]>>('session:refFrames', { fallback: {} });
export const openedTabsItem = storage.defineItem<number[]>('session:openedTabs', { fallback: [] });
// Files the user picked in the side panel for browser_upload: copies kept in IndexedDB (too big for storage.*), purged after 24 h.
export type StoredFile = { id: string; name: string; type: string; size: number; addedAt: number; blob: Blob };
// Bumped on every change so open side panels re-read the list.
export const filesChangedItem = storage.defineItem<number>('session:filesChanged', { fallback: 0 });
const FILE_TTL = 24 * 60 * 60 * 1000;
async function files<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('senda-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('files', mode);
      const request = run(tx.objectStore('files'));
      tx.oncomplete = () => resolve(request?.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}
const filesChanged = () => filesChangedItem.setValue(Date.now());
// Files an upload is attaching right now (the background writes it); removing or purging them waits until that ends.
export const attachingItem = storage.defineItem<string[]>('session:attachingFiles', { fallback: [] });
let attachingWrites = Promise.resolve();
const editAttaching = (change: (ids: string[]) => string[]) => {
  const write = attachingWrites.then(async () => attachingItem.setValue(change(await attachingItem.getValue())));
  attachingWrites = write.catch(() => undefined);
  return write;
};
const drop = async (ids: string[]) => {
  await files('readwrite', (store) => ids.forEach((id) => store.delete(id)));
  await filesChanged();
};
export const fileStore = {
  async add(picked: File[]) {
    const now = Date.now();
    await files('readwrite', (store) => {
      for (const blob of picked) store.put({ id: crypto.randomUUID(), name: blob.name, type: blob.type, size: blob.size, addedAt: now, blob });
    });
    await filesChanged();
  },
  list: () => files<StoredFile[]>('readonly', (store) => store.getAll()),
  async remove(ids: string[]) {
    // At most ~30 s, in case a background restart left the list behind.
    for (let waited = 0; waited < 30_000 && (await attachingItem.getValue()).some((id) => ids.includes(id)); waited += 200)
      await new Promise((resolve) => setTimeout(resolve, 200));
    await drop(ids);
  },
  // Runs attach while holding the files, so a removal or purge waits for it. attach gets the files, or null if any is gone or
  // older than 24 h; the copies stay until attach calls done() after the page took them.
  async hold<T>(ids: string[], attach: (held: StoredFile[] | null, done: () => Promise<void>) => Promise<T>): Promise<T> {
    await editAttaching((current) => [...current, ...ids]);
    try {
      const now = Date.now();
      const stored = await fileStore.list();
      const found = ids.map((id) => stored.find((file) => file.id === id && now - file.addedAt < FILE_TTL));
      return await attach(found.some((file) => !file) ? null : (found as StoredFile[]), () => drop(ids));
    } finally {
      await editAttaching((current) => current.filter((id) => !ids.includes(id)));
    }
  },
  async purge(now = Date.now()) {
    const old = (await fileStore.list()).filter((f) => now - f.addedAt >= FILE_TTL).map((f) => f.id);
    if (old.length) await fileStore.remove(old);
  },
};
