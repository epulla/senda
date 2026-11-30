import { ErrorCode } from '@senda/protocol';
import { installDialogGuard, restoreDialogs, takeDialogs, type DialogRecord } from '../injected/dialogs';
import { wrapExternal } from '../core/snapshot-format';
import { isAgentTab } from './agent-tabs';
import { CommandError } from './commands/shared';
const TIMEOUT = 'timeout' as const;
// acted: the blocked step may already have clicked, so retrying blindly could do it twice.
export const pageDialog = (acted = false) =>
  new CommandError(
    ErrorCode.PAGE_DIALOG,
    acted
      ? 'The page opened a browser dialog (alert, confirm or prompt) that Senda could not answer; the click may already have happened. Ask the user to answer it in the browser, then take a snapshot to check the result before trying again.'
      : 'The page is showing a browser dialog (alert, confirm or prompt) that Senda could not answer. Ask the user to answer it in the browser, then try again.',
  );
// Runs in the page's own world. A native dialog that is already open blocks the page, so it gives up after 1 s.
function inPage<T>(tabId: number, func: () => T) {
  return Promise.race([
    browser.scripting
      .executeScript({ target: { tabId }, world: 'MAIN', func } as any)
      .then(([first]: any[] = []) => first?.result as T | undefined, () => undefined),
    new Promise<typeof TIMEOUT>((resolve) => setTimeout(resolve, 1000, TIMEOUT)),
  ]);
}
// Throws PAGE_DIALOG when the page is stuck on a native dialog (opened before the guard, or through a kept reference).
export async function guardTab(tabId: number): Promise<void> {
  if ((await inPage(tabId, installDialogGuard)) === TIMEOUT) throw pageDialog();
}
// Bounds an injected step that a native dialog can block.
export const bounded = <T>(work: Promise<T>, acted = false, ms = 5000) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(pageDialog(acted)), ms))]);
const valid = (record: any): record is DialogRecord =>
  ['alert', 'confirm', 'prompt'].includes(record?.type) &&
  ['ok', 'cancelled'].includes(record?.answer) &&
  typeof record?.message === 'string' &&
  record.message.length <= 2000;
// Dialogs the page opened since the last report; their text is page content, so it comes wrapped as external.
export async function dialogReport(tabId: number): Promise<DialogRecord[]> {
  const taken = await inPage(tabId, takeDialogs);
  if (!Array.isArray(taken)) return [];
  const records = taken.filter(valid).slice(0, 20);
  if (!records.length) return [];
  let origin = 'unknown';
  try {
    origin = new URL((await browser.tabs.get(tabId)).url || '').host || 'unknown';
  } catch {}
  return records.map(({ type, message, answer }) => ({ type, message: wrapExternal(origin, message), answer }));
}
// A tab moved out of 🤖 MCP gets the browser's own dialogs back.
browser.tabs.onUpdated.addListener(async (id, change) => {
  if (change.groupId === undefined || (await isAgentTab(id))) return;
  await inPage(id, restoreDialogs);
});
