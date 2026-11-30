import { settleDom, snapshotPage } from '../../injected/snapshot';
import { wrapExternal } from '../../core/snapshot-format';
import { refNotFound, target } from './shared';
import { noteExternal } from '../approvals';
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
const LOADING = 'page shows no content yet; it may still be loading — snapshot again';
const BLOCKED = 'page blocks snapshots: ';
const SEE = '; use browser_screenshot to see it';
// Whether the page paints text in view: a text node whose middle hit-tests to its own element (clipped or covered text does not).
const showsText = () => {
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(), n = 0; node && n < 500; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    n++;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      if (r.width && r.height && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && node.parentElement?.contains(document.elementFromPoint(x, y))) return true;
    }
  }
  return false;
};
// Browser refusals to inject (store pages, chrome:// URLs, hosts blocked by policy).
const refused = (error: unknown) => /cannot be scripted|Cannot access (contents|a )/i.test(String(error));
// Settles and reads the page; whenever the tab loads another page meanwhile, waits for it and starts over on the new page.
// The whole call takes at most 8 s; past that it returns what it has with a "may still be loading" note.
export default async function snapshot(p: { ref?: string; tabId?: number }) {
  const tabId = await target(p.tabId);
  const deadline = Date.now() + 8000;
  const left = () => deadline - Date.now();
  let busy = false;
  let noResult = false;
  let shown = false;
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
          // An empty read of a page that paints text means the snapshot walk cannot reach it.
          const blank = typeof read === 'string' && p.ref === undefined && !read.trim();
          const seen = blank ? await guard(tabId, left(), run(tabId, showsText)) : false;
          if (seen !== 'navigated') {
            noResult = read === undefined;
            shown = seen === true;
            result = noResult ? '' : read;
            break;
          }
        }
      }
      await loaded(tabId, left());
    }
  } catch (error) {
    if (!refused(error)) throw error;
    blocked = error instanceof Error ? error.message : String(error);
  }
  if (result === null) throw refNotFound(p.ref!);
  const text = result ?? '';
  const tab = await browser.tabs.get(tabId);
  let origin = 'unknown';
  try {
    origin = new URL(tab.url || '').host || 'unknown';
  } catch {}
  await noteExternal(origin, text);
  const empty = result === undefined || (p.ref === undefined && !text.trim());
  const note = blocked
    ? `${BLOCKED}the browser does not let extensions read this page (${blocked})`
    : !empty
      ? busy && 'page still busy after your last action (e.g. button loading); snapshot again'
      : noResult
        ? `${BLOCKED}Senda's page script returned nothing${SEE}`
        : shown
          ? `${BLOCKED}it shows text Senda cannot reach in the page structure${SEE}`
          : LOADING;
  return { tabId, url: tab.url, title: tab.title, snapshot: wrapExternal(origin, text), ...(note && { note }) };
}
