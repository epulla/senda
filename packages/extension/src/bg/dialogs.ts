import { ErrorCode } from '@senda/protocol';
import { armDialog, installDialogGuard, restoreDialogs, takeDialogs, type DialogRecord } from '../injected/dialogs';
import { wrapExternal } from '../core/snapshot-format';
import { isAgentTab } from './agent-tabs';
import { CommandError } from './commands/shared';
// Proves to the page-side guard that a call comes from Senda; page scripts never see it.
const secret = crypto.randomUUID();
type Pending = DialogRecord & { documentId?: string };
// The last confirm/prompt Senda cancelled per tab, for a browser_click retry with dialog: "accept".
const pending = new Map<number, Pending>();
const TIMEOUT = 'timeout' as const;
export const pageDialog = () =>
  new CommandError(
    ErrorCode.PAGE_DIALOG,
    'The page is showing a browser dialog (alert, confirm or prompt) that Senda could not answer. Ask the user to answer it in the browser, then try again.',
  );
// Runs in the page's own world. A native dialog that is already open blocks the page, so it gives up after ms.
async function inPage<T>(target: { tabId: number; documentIds?: string[] }, func: (...args: any[]) => T, args: unknown[], ms = 1000) {
  return Promise.race([
    browser.scripting
      .executeScript({ target, world: 'MAIN', func, args } as any)
      .then(([first]: any[] = []) => (first ? { result: first.result as T, documentId: first.documentId as string | undefined } : undefined), () => undefined),
    new Promise<typeof TIMEOUT>((resolve) => setTimeout(resolve, ms, TIMEOUT)),
  ]);
}
// Throws PAGE_DIALOG when the page is stuck on a native dialog (opened before the guard, or through a kept reference).
export async function guardTab(tabId: number, disarm = false): Promise<void> {
  if ((await inPage({ tabId }, installDialogGuard, [secret, disarm])) === TIMEOUT) throw pageDialog();
}
// Bounds an injected action that a native dialog can block.
export const bounded = <T>(work: Promise<T>, ms = 5000) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(pageDialog()), ms))]);
const valid = (record: any): record is DialogRecord =>
  ['alert', 'confirm', 'prompt'].includes(record?.type) &&
  ['ok', 'cancelled', 'accepted'].includes(record?.answer) &&
  typeof record?.message === 'string' &&
  record.message.length <= 2000;
// Dialogs the page opened since the last report; their text is page content, so it comes wrapped as external.
export async function dialogReport(tabId: number): Promise<DialogRecord[]> {
  const taken = await inPage({ tabId }, takeDialogs, [secret]);
  if (!taken || taken === TIMEOUT || !Array.isArray(taken.result)) return [];
  const records = taken.result.filter(valid).slice(0, 20);
  for (const record of records)
    if (record.answer === 'accepted') pending.delete(tabId);
    else if (record.type !== 'alert') pending.set(tabId, { ...record, documentId: taken.documentId });
  if (!records.length) return [];
  let origin = 'unknown';
  try {
    origin = new URL((await browser.tabs.get(tabId)).url || '').host || 'unknown';
  } catch {}
  return records.map((record) => ({ ...record, message: wrapExternal(origin, record.message) }));
}
export const pendingDialog = (tabId: number) => pending.get(tabId);
// Arms the approved answer in the same document the dialog came from; anything else fails closed.
export async function armTab(tabId: number, asked: Pending, text: string | null): Promise<void> {
  const armed = await inPage(
    { tabId, ...(asked.documentId && { documentIds: [asked.documentId] }) },
    armDialog,
    [secret, { type: asked.type, message: asked.message, text }],
  );
  if (armed === TIMEOUT) throw pageDialog();
  if (armed?.result !== true) {
    pending.delete(tabId);
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'The page changed since that dialog; click again without dialog.');
  }
}
export const disarmTab = (tabId: number) => inPage({ tabId }, armDialog, [secret, null]);
browser.tabs.onRemoved.addListener((id) => void pending.delete(id));
// A tab moved out of 🤖 MCP gets the browser's own dialogs back.
browser.tabs.onUpdated.addListener(async (id, change) => {
  if (change.groupId === undefined || (await isAgentTab(id))) return;
  pending.delete(id);
  await inPage({ tabId: id }, restoreDialogs, [secret]);
});
