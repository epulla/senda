import { ErrorCode } from '@senda/protocol';
import { typeRef } from '../../injected/actions';
import { CommandError, originChanged, refNotFound, replaced, resolveRef, target } from './shared';
import { refGeneration } from '../../injected/snapshot';
import { needsApproval } from '../../core/approvals';
import { requestApproval, riskSource } from '../approvals';
import { settingsItem, visitedHostsItem } from '../state';
import { bgText } from '../text';
export default function type(p: { ref: string; text: string; submit?: boolean; tabId?: number }) {
  return fill(p.ref, p.text, p.submit ?? false, p.tabId, false);
}
// Types into a field, or picks the option in a dropdown; selectOnly rejects anything but a dropdown.
export async function fill(ref: string, text: string | string[], submit: boolean, tabIdParam: number | undefined, selectOnly: boolean) {
  const tabId = await target(tabIdParam);
  const frame = await resolveRef(tabId, ref);
  const [{ result: generation = '' } = {}] = await frame.exec({ func: refGeneration });
  const url = frame.url;
  const host = new URL(url).host;
  const settings = await settingsItem.getValue();
  const strings = await bgText();
  const where = frame.frame ? strings.approval.inFrame(host, frame.frame.pageHost) : host;
  const taint = await riskSource(settings.askBefore);
  const reason = needsApproval({
    action: 'type',
    url,
    submit,
    visitedHosts: await visitedHostsItem.getValue(),
    allowedDomains: settings.allowedDomains,
    alwaysSites: settings.alwaysSites,
    askBefore: settings.askBefore,
    tainted: !!taint,
  }, strings.approval);
  if (reason) {
    await requestApproval({
      kind: 'generic',
      summary: selectOnly ? strings.approval.selectSummary(where) : strings.approval.typeSummary(where, submit),
      host,
      url,
      tabId,
      ref,
      frame: frame.frame,
      details: [[strings.approval.reasonLabel, reason]],
      source: taint || undefined,
      allowAlways: true,
    });
    await frame.check();
  }
  await frame.exec({ files: ['/runner.js'] });
  const [{ result } = {}] = await frame.exec({
    func: typeRef,
    args: [ref, text, submit, selectOnly, reason ? new URL(url).origin : '', generation],
  });
  if (result === 'ORIGIN_CHANGED') throw originChanged();
  if (result === 'STALE') throw replaced(ref);
  if (!result?.ok) throw refNotFound(ref);
  if (result.error) throw new CommandError(ErrorCode.INVALID_PARAMS, result.error);
  const done = { tabId, ...(result.reResolved && { reResolved: true }) };
  if (result.selected) return { ...done, selected: result.selected };
  if (result.detached) return { ...done, warning: 'field was replaced right after typing; value may be lost, take a new snapshot' };
  if (result.value !== undefined && result.value !== text)
    return { ...done, warning: `field value changed after typing (now "${result.value}")` };
  return done;
}
