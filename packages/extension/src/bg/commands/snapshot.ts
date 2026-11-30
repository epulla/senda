import { frameInfo, settleDom, snapshotPage } from '../../injected/snapshot';
import { wrapExternal } from '../../core/snapshot-format';
import { frameTarget, isBlocked, refNotFound, resolveRef, target } from './shared';
import { noteExternal } from '../approvals';
import { refFramesItem, settingsItem, type RefFrame } from '../state';
const frameGone = (error: unknown) => /Frame with ID \d+ was removed/.test(String(error));
// Resolves once the tab has finished loading, or after ms.
const loaded = (tabId: number, ms: number) =>
  new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(updated);
      resolve();
    };
    const updated = (id: number, change: { status?: string }) => id === tabId && change.status === 'complete' && finish();
    const timer = setTimeout(finish, Math.max(0, ms));
    browser.tabs.onUpdated.addListener(updated);
    browser.tabs.get(tabId).then((tab) => tab.status === 'complete' && finish(), finish);
  });
// Runs a page script until it answers, the tab starts loading another page (or its frame goes away), or ms pass.
// A page left for the back/forward cache is frozen and never answers, so the load event is what ends the wait.
async function guard<T>(tabId: number, ms: number, run: () => Promise<T>): Promise<T | 'navigated' | 'timeout'> {
  let stop = () => {};
  const watch = new Promise<'navigated' | 'timeout'>((resolve) => {
    const updated = (id: number, change: { status?: string }) => id === tabId && change.status === 'loading' && resolve('navigated');
    const timer = setTimeout(resolve, Math.max(0, ms), 'timeout');
    browser.tabs.onUpdated.addListener(updated);
    stop = () => {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(updated);
    };
  });
  try {
    return await Promise.race([run().catch((error) => (frameGone(error) ? ('navigated' as const) : Promise.reject(error))), watch]);
  } finally {
    stop();
  }
}
const run = <T>(tabId: number, func: (...args: any[]) => T | Promise<T>, args: unknown[] = []) => async () => {
  const [{ result } = {}] = await browser.scripting.executeScript({ target: { tabId }, func, args } as any);
  return result as Awaited<T> | undefined;
};
const MARKER = /^\u0000frame:(\d+)$/;
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};
const saveFrames = async (tabId: number, frames?: RefFrame[]) => {
  const all = await refFramesItem.getValue();
  if (frames) all[tabId] = frames;
  else delete all[tabId];
  await refFramesItem.setValue(all);
};
// A scoped snapshot re-stamps the owning frame; if it now has more refs, frames whose numbers it took are forgotten.
async function grow(tabId: number, owner: { frameId: number }, lastRef: number | undefined) {
  const frames = (await refFramesItem.getValue())[tabId];
  const own = frames?.find((f) => f.frameId === owner.frameId);
  if (!frames || !own || lastRef === undefined || lastRef <= own.last) return;
  own.last = lastRef;
  await saveFrames(tabId, frames.filter((f) => f === own || f.first > lastRef || f.last < own.first));
}
// Fills each child-frame marker with that frame's own snapshot, indented under "[iframe <origin>]", numbering its refs after
// every ref before it (top page first, then frames in page order), and remembers each frame's ref range for the ref commands.
async function addFrames(tabId: number, text: string, deadline: number) {
  const infos = (await browser.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameInfo }).catch(() => [])).filter(
    (f) => f.result,
  ) as Array<{ frameId: number; documentId?: string; result: ReturnType<typeof frameInfo> }>;
  const top = infos.find((f) => f.frameId === 0);
  if (!top) return text.replace(/^\u0000frame:\d+$/gm, '[iframe]');
  const blocked = (await settingsItem.getValue()).blockedDomains;
  const frames: RefFrame[] = [{ frameId: 0, documentId: top.documentId, ...top.result, first: 1, last: top.result.lastRef }];
  let last = top.result.lastRef;
  const run = async <T>(frame: (typeof infos)[number], func: (...args: any[]) => T, args: unknown[] = []) =>
    Promise.race([
      browser.scripting
        .executeScript({ target: frameTarget(tabId, frame), func, args } as any)
        .then((r: any) => r[0]?.result as T | undefined, () => undefined),
      new Promise<undefined>((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()))),
    ]);
  const fill = async (path: number[], text: string): Promise<string> => {
    const kids = infos.filter((f) => f.result.path.length === path.length + 1 && path.every((i, at) => f.result.path[at] === i));
    for (const kid of kids) if (!text.includes(`\u0000frame:${kid.result.path.at(-1)}`)) text += `\n\u0000frame:${kid.result.path.at(-1)}`;
    const out: string[] = [];
    for (const line of text.split('\n')) {
      const index = MARKER.exec(line)?.[1];
      if (index === undefined) {
        out.push(line);
        continue;
      }
      const kid = kids.find((f) => f.result.path.at(-1) === Number(index));
      if (!kid) {
        out.push('[iframe]');
        continue;
      }
      const head = `[iframe ${kid.result.origin}]`;
      if (isBlocked(blocked, kid.result.url)) {
        out.push(`${head} (blocked)`);
        continue;
      }
      const read = await run(kid, snapshotPage, [null, last]);
      const after = typeof read === 'string' ? await run(kid, frameInfo) : undefined;
      if (typeof read !== 'string' || !after) {
        out.push(`${head} (not readable)`);
        continue;
      }
      frames.push({ frameId: kid.frameId, documentId: kid.documentId, ...after, first: last + 1, last: after.lastRef });
      last = after.lastRef;
      await noteExternal(hostOf(after.url) || 'unknown', read);
      const inner = await fill(kid.result.path, read);
      out.push(head, ...inner.split('\n').filter((l) => l.trim()).map((l) => `  ${l}`));
    }
    return out.join('\n');
  };
  const out = await fill([], text);
  await saveFrames(tabId, frames.map(({ lastRef: _, ...f }: any) => f));
  return out;
}
// A ref inside a child frame: snapshot just that element there, with the frame's own numbering.
async function frameScope(tabId: number, ref: string) {
  const n = Number(ref);
  const owner = (await refFramesItem.getValue())[tabId]?.find((f) => f.frameId !== 0 && n >= f.first && n <= f.last);
  if (!owner) return undefined;
  const frame = await resolveRef(tabId, ref);
  const [{ result } = {}] = await frame.exec({ func: snapshotPage, args: [ref, owner.first - 1] });
  if (typeof result !== 'string') throw refNotFound(ref);
  const [{ result: after } = {}] = await frame.exec({ func: frameInfo });
  await grow(tabId, owner, after?.lastRef);
  return { text: result.replace(/^\u0000frame:\d+$/gm, '[iframe]'), host: hostOf(owner.url) || 'unknown' };
}
// An empty read may be a page still loading or one whose content the snapshot cannot reach (WhatsApp-style layouts, canvas).
const LOADING =
  'page shows no readable content yet; it may still be loading (snapshot again) or hide its content from Senda (use browser_screenshot to see it)';
// Browser refusals to inject (store pages, chrome:// URLs, hosts blocked by policy).
const refused = (error: unknown) => /cannot be scripted|Cannot access (contents|a )/i.test(String(error));
// Settles and reads the page; whenever the tab loads another page meanwhile, waits for it and starts over on the new page.
// The whole call takes at most 8 s; past that it returns what it has with a "may still be loading" note.
export default async function snapshot(p: { ref?: string; tabId?: number }) {
  const tabId = await target(p.tabId);
  const scoped = p.ref === undefined ? undefined : await frameScope(tabId, p.ref);
  if (scoped) {
    const tab = await browser.tabs.get(tabId);
    await noteExternal(scoped.host, scoped.text);
    return { tabId, url: tab.url, title: tab.title, snapshot: wrapExternal(scoped.host, scoped.text) };
  }
  const deadline = Date.now() + 8000;
  const left = () => deadline - Date.now();
  let busy = false;
  let blocked = '';
  let result: string | null | undefined;
  try {
    while (result === undefined && left() > 0) {
      const settled = await guard(tabId, left() - 1000, run(tabId, settleDom));
      if (settled !== 'navigated') {
        busy = settled === true || settled === 'timeout';
        const read = await guard(tabId, left(), run(tabId, snapshotPage, p.ref === undefined ? [] : [p.ref]));
        if (read === 'timeout') break;
        if (read !== 'navigated') {
          result = read;
          break;
        }
      }
      await loaded(tabId, left());
    }
  } catch (error) {
    if (!refused(error)) throw error;
    blocked = error instanceof Error ? error.message : String(error);
  }
  if (result === null) throw refNotFound(p.ref!);
  let text = result ?? '';
  if (p.ref !== undefined) {
    if (result !== undefined) await grow(tabId, { frameId: 0 }, (await run(tabId, frameInfo)().catch(() => undefined))?.lastRef);
    text = text.replace(/^\u0000frame:\d+$/gm, '[iframe]');
  } else if (text.includes('\u0000frame:')) text = await addFrames(tabId, text, Math.max(deadline, Date.now() + 2000));
  else await saveFrames(tabId);
  const tab = await browser.tabs.get(tabId);
  let origin = 'unknown';
  try {
    origin = new URL(tab.url || '').host || 'unknown';
  } catch {}
  await noteExternal(origin, text);
  const empty = result === undefined || (p.ref === undefined && !text.trim());
  const note = blocked
    ? `page blocks snapshots: the browser does not let extensions read this page (${blocked})`
    : empty
      ? LOADING
      : busy && 'page still busy after your last action (e.g. button loading); snapshot again';
  return { tabId, url: tab.url, title: tab.title, snapshot: wrapExternal(origin, text), ...(note && { note }) };
}
