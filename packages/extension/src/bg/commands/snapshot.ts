import { frameInfo, settleDom, snapshotPage } from '../../injected/snapshot';
import { wrapExternal } from '../../core/snapshot-format';
import { ErrorCode } from '@senda/protocol';
import { CommandError, frameTarget, isBlocked, refNotFound, resolveRef, target } from './shared';
import { noteExternal, noteReads } from '../approvals';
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
const MARKERS = /^\u0000frame:\d+$/gm;
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};
// The ref map of every tab is one storage item: changes go through one queue so tabs don't overwrite each other's.
let frameWrites = Promise.resolve();
const editFrames = (change: (all: Record<number, RefFrame[]>) => void) => {
  const write = frameWrites.then(async () => {
    const all = await refFramesItem.getValue();
    change(all);
    await refFramesItem.setValue(all);
  });
  // A failed write fails its own snapshot only; later writes still run.
  frameWrites = write.catch(() => undefined);
  return write;
};
const saveFrames = (tabId: number, frames?: RefFrame[]) =>
  editFrames((all) => {
    if (frames) all[tabId] = frames;
    else delete all[tabId];
  });
const lastIssued = (frames: RefFrame[] = []) => Math.max(0, ...frames.flatMap((f) => f.ranges.map(([, last]) => last)));
// After a scoped read the owning frame may have numbered new elements; those numbers (all above every issued ref) are its too.
// Only for the same document and numbering the frame was published with; anything else leaves the map as it is.
const claim = (tabId: number, frameId: number, info: { lastRef: number; generation: string } | undefined, documentId?: string) =>
  editFrames((all) => {
    const owner = all[tabId]?.find((f) => f.frameId === frameId);
    const from = lastIssued(all[tabId]) + 1;
    if (!owner || !info || info.generation !== owner.generation || (documentId && owner.documentId && documentId !== owner.documentId)) return;
    if (info.lastRef >= from) owner.ranges.push([from, info.lastRef]);
  });
// A frame that doesn't answer in time fails the scoped read; a late answer is never used.
const SCOPED_MS = 5000;
const inTime = <T>(work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new CommandError(ErrorCode.TIMEOUT, 'The frame did not answer in time; take a new snapshot.')), SCOPED_MS),
    ),
  ]);
// Fills each child frame's marker (or the end of its parent, for frames inside inline text) with that frame's own snapshot,
// indented under "[iframe <origin>]", numbering its refs after every ref before it (top page first, then frames in page order),
// and remembers each frame's refs for the ref commands.
// Returns null (and forgets the tab's refs) if the top page is no longer the document that was just read.
async function addFrames(tabId: number, text: string, deadline: number, parts: Array<{ host: string; text: string }>, topDoc?: string) {
  // A frame still loading (or frozen) can keep this call from answering; the snapshot's deadline bounds it like every other read.
  const probe = browser.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameInfo }).catch(() => []);
  const timeout = new Promise<[]>((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()), []));
  const infos = (await Promise.race([probe, timeout])).filter((f) => f.result) as Array<{
    frameId: number;
    documentId?: string;
    result: ReturnType<typeof frameInfo>;
  }>;
  const top = infos.find((f) => f.frameId === 0);
  if (!top || (topDoc && top.documentId !== topDoc)) {
    await saveFrames(tabId);
    return null;
  }
  const blocked = (await settingsItem.getValue()).blockedDomains;
  const frames: RefFrame[] = [
    {
      frameId: 0,
      documentId: top.documentId,
      path: [],
      origin: top.result.origin,
      url: top.result.url,
      generation: top.result.generation,
      ranges: [[1, top.result.lastRef]],
    },
  ];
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
    const placed = new Set([...text.matchAll(MARKERS)].map((m) => MARKER.exec(m[0])![1]));
    for (const kid of kids) if (!placed.has(String(kid.result.path.at(-1)))) text += `\n\u0000frame:${kid.result.path.at(-1)}`;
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
      if (isBlocked(blocked, kid.result.url) || isBlocked(blocked, kid.result.origin)) {
        out.push(`${head} (blocked)`);
        continue;
      }
      // Without a document id the read could land on another page than the one just checked.
      if (!kid.documentId) {
        out.push(`${head} (not readable in this browser)`);
        continue;
      }
      const read = await run(kid, snapshotPage, [null, last]);
      const after = typeof read === 'string' ? await run(kid, frameInfo) : undefined;
      if (typeof read !== 'string' || !after) {
        out.push(`${head} (not readable)`);
        continue;
      }
      frames.push({
        frameId: kid.frameId,
        documentId: kid.documentId,
        path: after.path,
        origin: after.origin,
        url: after.url,
        generation: after.generation,
        ranges: [[last + 1, after.lastRef]],
      });
      last = after.lastRef;
      parts.push({ host: hostOf(after.url) || 'unknown', text: read.replace(MARKERS, '') });
      const inner = await fill(kid.result.path, read);
      out.push(head, ...inner.split('\n').filter((l) => l.trim()).map((l) => `  ${l}`));
    }
    return out.join('\n');
  };
  const out = await fill([], text);
  await saveFrames(tabId, frames);
  return out;
}
// A ref inside a child frame: snapshot just that element there; new elements get numbers above every issued ref.
async function frameScope(tabId: number, ref: string) {
  const n = Number(ref);
  const frames = (await refFramesItem.getValue())[tabId];
  const owner = frames?.find((f) => f.frameId !== 0 && f.ranges.some(([first, last]) => n >= first && n <= last));
  if (!owner) return undefined;
  const frame = await resolveRef(tabId, ref);
  const [{ result } = {}] = await inTime(frame.exec({ func: snapshotPage, args: [ref, lastIssued(frames), owner.generation] }));
  if (typeof result !== 'string') throw refNotFound(ref);
  const [{ result: after } = {}] = await inTime(frame.exec({ func: frameInfo }));
  await claim(tabId, owner.frameId, after, owner.documentId);
  return { text: result.replace(MARKERS, '[iframe]'), host: hostOf(owner.url) || 'unknown' };
}
// An empty read may be a page still loading or one whose content the snapshot cannot reach (WhatsApp-style layouts, canvas).
const LOADING =
  'page shows no readable content yet; it may still be loading (snapshot again) or hide its content from Senda (use browser_screenshot to see it)';
// Browser refusals to inject (store pages, chrome:// URLs, hosts blocked by policy).
const refused = (error: unknown) => /cannot be scripted|Cannot access (contents|a )/i.test(String(error));
// Settles and reads the page; whenever the tab loads another page meanwhile, waits for it and starts over on the new page.
// The whole call takes at most 8 s; past that it returns what it has with a "may still be loading" note.
// Snapshots of one tab run one at a time: each numbers its new refs after the last one issued, which an overlapping read would also take.
const tabQueues = new Map<number, Promise<unknown>>();
export default async function snapshot(p: { ref?: string; tabId?: number }) {
  const tabId = await target(p.tabId);
  const job = (tabQueues.get(tabId) ?? Promise.resolve()).then(() => read(p, tabId));
  const tail = job.catch(() => undefined);
  tabQueues.set(tabId, tail);
  void tail.then(() => tabQueues.get(tabId) === tail && tabQueues.delete(tabId));
  return job;
}
async function read(p: { ref?: string; tabId?: number }, tabId: number) {
  const scoped = p.ref === undefined ? undefined : await frameScope(tabId, p.ref);
  if (scoped) {
    const tab = await browser.tabs.get(tabId);
    await noteExternal(scoped.host, scoped.text);
    return { tabId, url: tab.url, title: tab.title, snapshot: wrapExternal(scoped.host, scoped.text) };
  }
  const published = (await refFramesItem.getValue())[tabId];
  const issued = lastIssued(published);
  const topGeneration = published?.find((f) => f.frameId === 0)?.generation ?? '';
  const deadline = Date.now() + 8000;
  const left = () => deadline - Date.now();
  let busy = false;
  let blocked = '';
  let result: string | null | undefined;
  let topDoc: string | undefined;
  let changed = false;
  try {
    while (result === undefined && left() > 0) {
      const settled = await guard(tabId, left() - 1000, run(tabId, settleDom));
      if (settled !== 'navigated') {
        busy = settled === true || settled === 'timeout';
        const read = await guard(tabId, left(), async () => {
          const [{ result: text, documentId } = {} as { result?: string | null; documentId?: string }] = await browser.scripting.executeScript({
            target: { tabId },
            func: snapshotPage,
            args: p.ref === undefined ? [] : [p.ref, issued, topGeneration],
          } as any);
          topDoc = documentId;
          return text as string | null | undefined;
        });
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
  const tab = await browser.tabs.get(tabId);
  const origin = hostOf(tab.url || '') || 'unknown';
  // Each frame's text counts as read from its own site; addFrames adds the frames' parts.
  const parts = [{ host: origin, text: text.replace(MARKERS, '') }];
  if (p.ref !== undefined) {
    if (result !== undefined) await claim(tabId, 0, await run(tabId, frameInfo)().catch(() => undefined), topDoc);
    text = text.replace(MARKERS, '[iframe]');
  } else if (result !== undefined) {
    const stitched = await addFrames(tabId, text, Math.max(deadline, Date.now() + 2000), parts, topDoc);
    changed = stitched === null;
    text = stitched ?? text.replace(MARKERS, '[iframe]');
  }
  await noteReads(parts);
  const empty = result === undefined || (p.ref === undefined && !text.trim());
  const note = blocked
    ? `page blocks snapshots: the browser does not let extensions read this page (${blocked})`
    : changed
      ? 'the page changed while Senda read it, so these refs are not usable; take a new snapshot'
    : empty
      ? LOADING
      : busy && 'page still busy after your last action (e.g. button loading); snapshot again';
  return { tabId, url: tab.url, title: tab.title, snapshot: wrapExternal(origin, text, parts), ...(note && { note }) };
}
