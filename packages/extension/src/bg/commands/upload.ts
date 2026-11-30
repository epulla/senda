import { ErrorCode } from '@senda/protocol';
import { attachFiles, dropUpload, probeFileInput, receiveChunk } from '../../injected/actions';
import { CommandError, isBlocked, originChanged, refNotFound, replaced, resolveRef, target } from './shared';
import { isAgentTab } from '../agent-tabs';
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

// Files an upload is using right now, so two calls can't attach the same file.
const inFlight = new Set<string>();
// The server stops waiting at 125 s; past this, nothing more reaches the page.
const BUDGET = 115_000;
// Longest the final step (and so the files lock) may take; the page refuses to attach after it.
const COMMIT_MS = 10_000;
const timedOut = () => new CommandError(ErrorCode.TIMEOUT, 'The upload took too long; nothing was attached. Try again.');
const removed = () => new CommandError(ErrorCode.INVALID_PARAMS, 'The user removed a file from Senda (or it expired); call browser_files again.');

export default async function upload(p: { ref: string; fileIds: string[]; tabId?: number }) {
  // The budget starts with the request, before anything else can take time.
  const deadline = Date.now() + BUDGET;
  const tabId = await target(p.tabId);
  if (p.fileIds.some((id) => inFlight.has(id)))
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'A file is already being attached by another call; wait for it to finish.');
  p.fileIds.forEach((id) => inFlight.add(id));
  try {
    return await attach(p, tabId, deadline);
  } finally {
    p.fileIds.forEach((id) => inFlight.delete(id));
  }
}

async function attach(p: { ref: string; fileIds: string[] }, tabId: number, deadline: number) {
  const left = () => deadline - Date.now();
  const within = <T>(ms: number, work: Promise<T>, late: () => Error) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(late()), Math.max(0, ms))));
    return Promise.race([work, expired]).finally(() => clearTimeout(timer));
  };
  const current = async () => {
    const stored = await fileStore.list();
    return p.fileIds.map((id) => stored.find((file) => file.id === id));
  };
  const files = await current();
  if (files.some((file) => !file))
    throw new CommandError(ErrorCode.INVALID_PARAMS, 'Unknown file id; call browser_files for the files the user added in the Senda side panel.');
  const picked = files as NonNullable<(typeof files)[number]>[];
  const frame = await resolveRef(tabId, p.ref);
  const url = frame.url;
  const origin = new URL(url).origin;
  const blocked = async () => {
    if (isBlocked((await settingsItem.getValue()).blockedDomains, url))
      throw new CommandError(ErrorCode.DOMAIN_BLOCKED, `Domain ${new URL(url).host} is blocked.`);
  };
  await blocked();
  const token = crypto.randomUUID();
  const [{ result: probe } = {}] = await frame.exec({ func: probeFileInput, args: [p.ref, token, frame.generation] });
  if (probe?.error === 'stale') throw replaced(p.ref);
  if (!probe || probe.error === 'missing') throw refNotFound(p.ref);
  if (probe.error === 'none')
    throw new CommandError(ErrorCode.INVALID_PARAMS, `Ref ${p.ref} is not a file field and Senda found none it opens. ${MANUAL}`);
  if (probe.error === 'ambiguous')
    throw new CommandError(ErrorCode.INVALID_PARAMS, `Ref ${p.ref} is near several file fields; use the ref of the field itself (snapshot shows "(file)" or "(file, hidden)").`);
  if (probe.error) throw new CommandError(ErrorCode.INVALID_PARAMS, `The file field is disabled. ${MANUAL}`);
  try {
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
    // Anything may have changed while the card was open: settings, the tab's group, the files themselves.
    const stillAllowed = async () => {
      await blocked();
      if (!(await isAgentTab(tabId))) throw new CommandError(ErrorCode.DENIED_BY_USER, 'The tab left the 🤖 MCP group; nothing was attached.');
    };
    await stillAllowed();
    if ((await current()).some((file) => !file)) throw removed();
    for (const [index, file] of picked.entries())
      for (let at = 0; at < file.size; at += CHUNK) {
        if (left() <= 0) throw timedOut();
        const bytes = new Uint8Array(await file.blob.slice(at, at + CHUNK).arrayBuffer());
        const [{ result: kept } = {}] = await within(left(), frame.exec({ func: receiveChunk, args: [token, origin, index, base64(bytes)] }), timedOut);
        if (!kept) throw originChanged();
      }
    // Same checks again, under the files lock, right before the field gets the files; they stay in Senda until the page has them.
    if (left() <= 0) throw timedOut();
    return await fileStore.hold(p.fileIds, left(), async (held, done) => {
      await stillAllowed();
      if (!held) throw removed();
      const commitBy = Date.now() + Math.min(COMMIT_MS, left());
      const [{ result } = {}] = await within(
        commitBy - Date.now() + 1000,
        frame.exec({
          func: attachFiles,
          args: [token, origin, picked.map((file) => ({ name: file.name, type: file.type, lastModified: file.addedAt })), commitBy],
        }),
        () =>
          new CommandError(
            ErrorCode.TIMEOUT,
            "The page didn't confirm in time; it may already have the file(s) (Senda kept its copy). Check the field before trying again.",
          ),
      );
      if (result?.error === 'late') throw timedOut();
      if (result?.error === 'ORIGIN_CHANGED') throw originChanged();
      if (result?.error === 'missing')
        throw new CommandError(ErrorCode.REF_NOT_FOUND, `The file field changed or went away; take a new snapshot. ${MANUAL}`);
      if (!result || 'error' in result)
        throw new CommandError(ErrorCode.INVALID_PARAMS, `The page did not take the file(s); it may only accept drag and drop. ${MANUAL}`);
      const kept = await done().then(() => false, () => true);
      return { tabId, accepted: result.accepted, ...(kept && { warning: "attached, but Senda couldn't delete its copy; the user can remove it in the side panel" }) };
    }).catch((error) => {
      // Waiting for the files lock (a removal in progress) ran out of time.
      throw error instanceof DOMException && error.name === 'TimeoutError' ? timedOut() : error;
    });
  } catch (error) {
    // Best effort, not awaited: a stalled page must not hold back reporting the failure.
    void frame.exec({ func: dropUpload, args: [token] }).catch(() => undefined);
    throw error;
  }
}
