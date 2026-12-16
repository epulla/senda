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
  if (reason) {
    await requestApproval({
      kind: 'generic',
      summary: text.approval.clickSummary(label || text.approval.element, frame.frame ? text.approval.inFrame(host, frame.frame.pageHost) : host),
      host,
      url,
      tabId,
      ref: p.ref,
      frame: frame.frame,
      details: [[text.approval.reasonLabel, reason]],
      source: taint || undefined,
      allowAlways: true,
    });
    await frame.check();
  }
  await bounded(frame.exec({ files: ['/runner.js'] }));
  const run = () => bounded(frame.exec({ func: clickRef, args: [p.ref, reason ? new URL(url).origin : '', frame.generation] }), true);
  const auto = p.dialog === 'accept' && skipsApproval({ ...settings, url, tainted: !!taint });
  const [{ result } = {}] = await (auto ? withAccept(tabId, run) : run());
  if (result === 'ORIGIN_CHANGED') throw originChanged();
  if (result === 'STALE') throw replaced(p.ref);
  if (!result) throw refNotFound(p.ref);
  return { tabId, ...result };
}
