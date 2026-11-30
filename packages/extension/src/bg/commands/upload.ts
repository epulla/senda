import { ErrorCode } from '@senda/protocol';
import { attachFiles, probeFileInput, receiveChunk } from '../../injected/actions';
import { CommandError, originChanged, refNotFound, resolveRef, target } from './shared';
import { needsApproval } from '../../core/approvals';
import { fileSize } from '../../core/files';
import { requestApproval, riskSource } from '../approvals';
import { fileStore, settingsItem, visitedHostsItem } from '../state';
import { bgText } from '../text';

// Bytes go to the page in pieces so neither side holds one huge message.
const CHUNK = 8 * 1024 * 1024;
const MANUAL = 'Ask the user to attach the file(s) themselves: click the upload field on the page and pick them from their computer.';
const base64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

export default async function upload(p: { ref: string; fileIds: string[]; tabId?: number }) {
  const tabId = await target(p.tabId);
  const stored = await fileStore.list();
  const files = p.fileIds.map((id) => stored.find((file) => file.id === id));
  if (files.some((file) => !file))
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'Unknown file id; call browser_files for the files the user added in the Senda side panel.');
  const picked = files as NonNullable<(typeof files)[number]>[];
  const frame = await resolveRef(tabId, p.ref);
  const url = frame.url;
  const origin = new URL(url).origin;
  const token = crypto.randomUUID();
  const [{ result: probe } = {}] = await frame.exec({ func: probeFileInput, args: [p.ref, token] });
  if (!probe || probe.error === 'missing') throw refNotFound(p.ref);
  if (probe.error === 'none')
    throw new CommandError(ErrorCode.INVALID_PARAMS, `Ref ${p.ref} is not a file field and Senda found none it opens. ${MANUAL}`);
  if (probe.error === 'ambiguous')
    throw new CommandError(ErrorCode.INVALID_PARAMS, `Ref ${p.ref} is near several file fields; use the ref of the field itself (snapshot shows "(file)" or "(file, hidden)").`);
  if (probe.error) throw new CommandError(ErrorCode.INVALID_PARAMS, `The file field is disabled. ${MANUAL}`);
  if (picked.length > 1 && !probe.multiple)
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'This field takes one file; pass one file id.');
  const settings = await settingsItem.getValue();
  const text = await bgText();
  const taint = await riskSource(settings.askBefore);
  const reason = needsApproval(
    {
      action: 'upload',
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
    const host = new URL(url).host;
    await requestApproval({
      kind: 'generic',
      summary: text.approval.uploadSummary(
        picked.map((file) => `${file.name} (${fileSize(file.size)})`).join(', '),
        frame.frame ? text.approval.inFrame(host, frame.frame.pageHost) : host,
      ),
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
  for (const [index, file] of picked.entries())
    for (let at = 0; at < file.size; at += CHUNK) {
      const bytes = new Uint8Array(await file.blob.slice(at, at + CHUNK).arrayBuffer());
      const [{ result: kept } = {}] = await frame.exec({ func: receiveChunk, args: [token, origin, index, base64(bytes)] });
      if (!kept) throw originChanged();
    }
  const [{ result } = {}] = await frame.exec({
    func: attachFiles,
    args: [token, origin, picked.map((file) => ({ name: file.name, type: file.type, lastModified: file.addedAt }))],
  });
  if (result?.error === 'ORIGIN_CHANGED') throw originChanged();
  if (!result || 'error' in result)
    throw new CommandError(ErrorCode.INVALID_PARAMS, `The page did not take the file(s); it may only accept drag and drop. ${MANUAL}`);
  await fileStore.remove(p.fileIds);
  return { tabId, accepted: result.accepted };
}
