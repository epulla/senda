import { clickRef } from '../../injected/actions';
import type { FoundRef } from '../../injected/snapshot';
import { originChanged, refNotFound, replaced, resolveRef, target } from './shared';
import { bounded, withAccept } from '../dialogs';
import { needsApproval, skipsApproval } from '../../core/approvals';
import { requestApproval, riskSource } from '../approvals';
import { settingsItem, visitedHostsItem } from '../state';
import { bgText } from '../text';
export default async function click(p: { ref: string; tabId?: number; dialog?: 'accept' }) {
  const tabId = await target(p.tabId);
  const frame = await resolveRef(tabId, p.ref);
  const url = frame.url;
  const host = new URL(url).host;
  // Every page script here is bounded: a native dialog the guard missed (the page kept the browser's own) would block it.
  const [{ result: label = '' } = {}] = await bounded(frame.exec({
    func: (ref: string) => {
      const { el: e } = ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef;
      return [e?.textContent, e?.getAttribute('aria-label'), (e as HTMLInputElement)?.value, e?.getAttribute('title')]
        .filter(Boolean)
        .join(' ');
    },
    args: [p.ref],
  }));
  const settings = await settingsItem.getValue();
  const text = await bgText();
  const taint = await riskSource(settings.askBefore);
  const reason = needsApproval({
    action: 'click',
    label,
    url,
    visitedHosts: await visitedHostsItem.getValue(),
    allowedDomains: settings.allowedDomains,
    alwaysSites: settings.alwaysSites,
    askBefore: settings.askBefore,
    tainted: !!taint,
  }, text.approval);
  const auto = p.dialog === 'accept' && skipsApproval({ ...settings, url, tainted: !!taint });
  // The user's Allow click on the page card gives the page user activation, so the guard lets the real confirm open for them.
  const handOff = p.dialog === 'accept' && !auto;
  if (reason || handOff) {
    const summary = text.approval.clickSummary(label || text.approval.element, frame.frame ? text.approval.inFrame(host, frame.frame.pageHost) : host);
    await requestApproval({
      kind: 'generic',
      summary: handOff ? `${summary} ${text.approval.confirmDialog}` : summary,
      host,
      url,
      tabId,
      ref: p.ref,
      frame: frame.frame,
      details: reason ? [[text.approval.reasonLabel, reason]] : [],
      source: taint || undefined,
      allowAlways: true,
    });
    await frame.check();
  }
  await bounded(frame.exec({ files: ['/runner.js'] }));
  const approvedOrigin = reason || handOff ? new URL(url).origin : '';
  // A hand-off waits while the user reads and answers the browser's dialog.
  const run = () => bounded(frame.exec({ func: clickRef, args: [p.ref, approvedOrigin, frame.generation] }), true, handOff ? 60_000 : undefined);
  const [{ result } = {}] = await (auto ? withAccept(tabId, run) : run());
  if (result === 'ORIGIN_CHANGED') throw originChanged();
  if (result === 'STALE') throw replaced(p.ref);
  if (!result) throw refNotFound(p.ref);
  return { tabId, ...result };
}
