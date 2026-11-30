import { ErrorCode } from '@senda/protocol';
import { isAgentTab, listAgentIds, untrackAgentTab } from '../agent-tabs';
import { refFramesItem, settingsItem, type RefFrame } from '../state';
import { guardTab } from '../dialogs';
export class CommandError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public data?: unknown,
  ) {
    super(message);
  }
}
export const refNotFound = (ref: string) =>
  new CommandError(ErrorCode.REF_NOT_FOUND, `Ref ${ref} not found; the page may have replaced it and no single match was left; take a new snapshot.`);
export const isBlocked = (blocked: string[], url: string) => {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {}
  return blocked.some((d) => host === d || host.endsWith(`.${d}`));
};
// documentIds pins the exact document (Chromium); elsewhere the frame id is the best there is.
export const frameTarget = (tabId: number, frame: Pick<RefFrame, 'frameId' | 'documentId'>) =>
  frame.documentId ? { tabId, documentIds: [frame.documentId] } : { tabId, frameIds: [frame.frameId] };
type Exec = (options: { func: (...args: any[]) => unknown; args?: unknown[] } | { files: string[] }) => Promise<Array<{ result?: any }>>;
// The frame that owns a ref in the tab's last snapshot (the top page unless a child frame's range holds it), with a runner for scripts there.
// check() runs after an approval: it throws ORIGIN_CHANGED if that frame is gone or shows another site.
// frame is set only for a child frame, with the top page's host for the approval card.
export async function resolveRef(
  tabId: number,
  ref: string,
): Promise<{ url: string; exec: Exec; check: () => Promise<void>; generation: string; frame?: { frameId: number; documentId?: string; pageHost: string } }> {
  const n = Number(ref);
  const published = (await refFramesItem.getValue())[tabId];
  const frame = published?.find((f) => f.frameId !== 0 && f.ranges.some(([first, last]) => n >= first && n <= last));
  if (!frame) {
    const url = (await browser.tabs.get(tabId)).url || '';
    return {
      url,
      // The numbering the AI's refs came from, as published with the map; none published fails the in-page check.
      generation: published?.find((f) => f.frameId === 0)?.generation ?? '',
      exec: (options) => browser.scripting.executeScript({ ...options, target: { tabId } } as any) as any,
      check: () => assertSameTarget(tabId, url),
    };
  }
  const blocked = (await settingsItem.getValue()).blockedDomains;
  if (isBlocked(blocked, frame.url) || isBlocked(blocked, frame.origin))
    throw new CommandError(ErrorCode.DOMAIN_BLOCKED, `Domain ${new URL(frame.url).host || frame.origin} is blocked.`);
  // A sandboxed (opaque) frame has no site to approve or match against settings, so Senda does not act in it.
  if (frame.origin === 'null')
    throw new CommandError(ErrorCode.DENIED_BY_USER, `Ref ${ref} is in a sandboxed frame whose site Senda can't verify; ask the user to do this step.`);
  // Only a document id pins the exact page; a frame id can hold another page by the time a script runs (Firefox has no document ids).
  if (!frame.documentId)
    throw new CommandError(ErrorCode.UNSUPPORTED_IN_BROWSER, `Ref ${ref} is inside a frame, and this browser can't pin a frame's page; ask the user to do this step.`);
  const target = frameTarget(tabId, frame);
  const stale = () => new CommandError(ErrorCode.REF_NOT_FOUND, `Ref ${ref} is in a frame that reloaded or closed; take a new snapshot.`);
  return {
    url: frame.url,
    generation: frame.generation,
    frame: { frameId: frame.frameId, documentId: frame.documentId, pageHost: new URL((await browser.tabs.get(tabId)).url || frame.url).host },
    check: async () => {
      const [{ result } = {}] = await browser.scripting.executeScript({ target, func: () => self.origin }).catch(() => []);
      if (result !== frame.origin || result === 'null') throw originChanged();
    },
    exec: (options) =>
      (browser.scripting.executeScript({ ...options, target } as any) as Promise<any>).catch(() => {
        throw stale();
      }),
  };
}
export const replaced = (ref: string) =>
  new CommandError(ErrorCode.REF_NOT_FOUND, `A newer snapshot renumbered the page while ref ${ref} waited; nothing was done. Use the refs from the latest snapshot.`);
export const originChanged = () =>
  new CommandError(ErrorCode.ORIGIN_CHANGED, 'The page changed to another site while waiting for approval; nothing was done. Take a new snapshot.');
export async function assertSameTarget(tabId: number, url: string) {
  let same = false;
  try {
    const now = new URL((await browser.tabs.get(tabId)).url || '').origin;
    same = now !== 'null' && now === new URL(url).origin;
  } catch {}
  if (!same) throw originChanged();
}
export const LEAVE_HINT =
  "The page may be showing a 'Leave site?' dialog (unsaved changes). Ask the user to click Leave, or use the page's own Cancel button.";
// Tabs whose navigation never started, likely held by a "Leave site?" dialog that blocks the page's scripts.
const stalledTabs = new Set<number>();
// Every command starts here: the tab also gets the native-dialog guard.
export async function target(tabId?: number, create = false): Promise<number> {
  const id = await pickTab(tabId, create);
  if (!stalledTabs.has(id)) {
    // navigate (create) may leave a page stuck on a native dialog; everything else stops with PAGE_DIALOG.
    if (id >= 0) await guardTab(id).catch((error) => (create ? undefined : Promise.reject(error)));
    return id;
  }
  const responds = await Promise.race([
    browser.scripting.executeScript({ target: { tabId: id }, func: () => true }).then(() => true, () => true),
    new Promise<boolean>((resolve) => setTimeout(resolve, 1000, false)),
  ]);
  if (!responds) throw new CommandError(ErrorCode.PAGE_DIALOG, LEAVE_HINT);
  stalledTabs.delete(id);
  await guardTab(id);
  return id;
}
async function pickTab(tabId?: number, create = false): Promise<number> {
  if (tabId !== undefined) {
    try {
      await browser.tabs.get(tabId);
    } catch {
      throw new CommandError(ErrorCode.TAB_GONE, `Tab ${tabId} is closed.`);
    }
    if (!(await isAgentTab(tabId)))
      throw new CommandError(ErrorCode.DENIED_BY_USER, 'Senda can only use tabs in the 🤖 MCP group. Move the tab into that group first.');
    return tabId;
  }
  for (const id of (await listAgentIds()).reverse()) {
    try {
      await browser.tabs.get(id);
      return id;
    } catch {
      untrackAgentTab(id);
    }
  }
  if (create) return -1;
  throw new CommandError(ErrorCode.TAB_GONE, 'No agent tab yet; call browser_navigate first.');
}
// Runs start, which loads a page and calls track with the tab id as soon as it knows it; resolves once start is done and that tab finishes loading.
// track(id, true) also forgets earlier loads of that tab, for when start loads another page in it (a new tab's blank page).
export function waitForLoad(start: (track: (id: number, reload?: boolean) => void) => Promise<unknown>, tabId?: number): Promise<number> {
  const completed = new Set<number>();
  const loading = new Set<number>();
  let started = false;
  return new Promise<number>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timer);
      clearTimeout(stall);
      browser.tabs.onUpdated.removeListener(updated);
      browser.tabs.onRemoved.removeListener(removed);
      browser.tabs.onReplaced.removeListener(replaced);
      if (error) reject(error);
      else resolve(tabId!);
    };
    const timer = setTimeout(() => finish(new CommandError(ErrorCode.TIMEOUT, 'Navigation timed out.')), 25000);
    // Chrome marks a tab loading as soon as a navigation starts; a "Leave site?" dialog holds it back.
    const stall = setTimeout(() => {
      if (tabId === undefined || loading.has(tabId)) return;
      stalledTabs.add(tabId);
      finish(new CommandError(ErrorCode.PAGE_DIALOG, LEAVE_HINT));
    }, 3000);
    const updated = (id: number, change: { status?: string }) => {
      if (change.status) loading.add(id);
      if (change.status !== 'complete') return;
      completed.add(id);
      if (started && id === tabId) finish();
    };
    const removed = (closed: number) => {
      if (closed === tabId) finish(new CommandError(ErrorCode.TAB_GONE, `Tab ${closed} was closed during navigation; another extension (e.g. one that closes duplicate tabs) may have closed it.`));
    };
    // Chrome can swap a tab for a new one (e.g. a discarded or prerendered page); keep following it.
    const replaced = (added: number, old: number) => {
      if (old !== tabId) return;
      tabId = added;
      loading.add(added);
      if (started && completed.has(added)) finish();
    };
    browser.tabs.onUpdated.addListener(updated);
    browser.tabs.onRemoved.addListener(removed);
    browser.tabs.onReplaced.addListener(replaced);
    const track = (id: number, reload = false) => {
      tabId = id;
      if (reload) completed.delete(id);
    };
    start(track).then(() => {
      started = true;
      if (completed.has(tabId!)) finish();
    }, finish);
  });
}
