import { ErrorCode } from '@senda/protocol';
import { pressKeyRef, probeKeyTarget } from '../../injected/actions';
import { CommandError, originChanged, refNotFound, replaced, resolveRef, target } from './shared';
import { refGeneration } from '../../injected/snapshot';
import { needsApproval } from '../../core/approvals';
import { requestApproval, riskSource } from '../approvals';
import { settingsItem, visitedHostsItem } from '../state';
import { bgText } from '../text';

export default async function pressKey(p: { key: string; ref?: string; tabId?: number }) {
  const tabId = await target(p.tabId);
  // Without a ref the key goes to the top page, which passes it on to a focused frame.
  const frame = await resolveRef(tabId, p.ref ?? '0');
  const [{ result: generation = '' } = {}] = await frame.exec({ func: refGeneration });
  const url = frame.url;
  const host = new URL(url).host;
  const marker = crypto.randomUUID();
  const [{ result: targetInfo = { missing: false, focusFailed: false, label: '', formField: false } } = {}] = await frame.exec({
    func: probeKeyTarget,
    args: p.ref === undefined ? [marker] : [marker, p.ref],
  });
  if (targetInfo.missing) throw refNotFound(p.ref!);
  if (targetInfo.focusFailed)
    throw new CommandError(ErrorCode.INVALID_PARAMS, `Ref ${p.ref} can't take keyboard focus; use browser_click instead.`);
  const submitting = p.key === 'Enter' && targetInfo.formField;
  let approvedOrigin = '';
  if (p.key === 'Enter' || p.key === 'Space') {
    const settings = await settingsItem.getValue();
    const text = await bgText();
    const where = frame.frame ? text.approval.inFrame(host, frame.frame.pageHost) : host;
    const taint = await riskSource(settings.askBefore);
    const reason = needsApproval(
      {
        action: submitting ? 'type' : 'click',
        label: targetInfo.label,
        submit: submitting,
        url,
        visitedHosts: await visitedHostsItem.getValue(),
        allowedDomains: settings.allowedDomains,
        alwaysSites: settings.alwaysSites,
        askBefore: settings.askBefore,
        tainted: !!taint,
      },
      text.approval,
    );
    if (reason) {
      try {
        await requestApproval({
          kind: 'generic',
          summary: submitting
            ? text.approval.typeSummary(where, true)
            : text.approval.clickSummary(targetInfo.label || text.approval.element, where),
          host,
          url,
          tabId,
          ref: p.ref,
          frame: frame.frame,
          details: [[text.approval.reasonLabel, reason]],
          source: taint || undefined,
          allowAlways: true,
        });
      } catch (error) {
        await frame.exec({
          func: (token: string) =>
            document
              .querySelector(`[data-senda-key-target="${CSS.escape(token)}"]`)
              ?.removeAttribute('data-senda-key-target'),
          args: [marker],
        });
        throw error;
      }
      await frame.check();
      approvedOrigin = new URL(url).origin;
    }
  }
  await frame.exec({ files: ['/runner.js'] });
  const [{ result } = {}] = await frame.exec({
    func: pressKeyRef,
    args: [p.key, marker, approvedOrigin, generation],
  });
  if (result === 'ORIGIN_CHANGED') throw originChanged();
  if (result === 'STALE') throw replaced(p.ref ?? p.key);
  if (result === 'FOCUS_MOVED')
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'Focus moved before the key press; try again.');
  return { tabId, focused: result, ...(targetInfo.reResolved && { reResolved: true }) };
}
