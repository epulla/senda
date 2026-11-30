import { armDialog, installDialogGuard, takeDialogs, type DialogRecord } from '../injected/dialogs';
// The last confirm/prompt Senda cancelled per tab, for a browser_click retry with dialog: "accept".
const pending = new Map<number, DialogRecord>();
// Runs in the page's own world; gives up after 1 s (a native dialog already open blocks the page) or where scripts can't run.
const inPage = <T>(tabId: number, func: (...args: any[]) => T, args: unknown[] = []) =>
  Promise.race([
    browser.scripting
      .executeScript({ target: { tabId }, world: 'MAIN', func, args } as any)
      .then(([first] = []) => (first as { result?: T } | undefined)?.result, () => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, 1000)),
  ]);
export const guardTab = (tabId: number, disarm = false) => inPage(tabId, installDialogGuard, [disarm]);
// Dialogs the page opened since the last report.
export async function dialogReport(tabId: number): Promise<DialogRecord[]> {
  const records = (await inPage(tabId, takeDialogs)) ?? [];
  for (const record of records)
    if (record.answer === 'accepted') pending.delete(tabId);
    else if (record.type !== 'alert') pending.set(tabId, record);
  return records;
}
export const pendingDialog = (tabId: number) => pending.get(tabId);
export const armTab = (tabId: number, message: string, text?: string) => inPage(tabId, armDialog, [message, text ?? null]);
