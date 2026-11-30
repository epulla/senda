import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ErrorCode } from '@senda/protocol';
import { stubBrowserWithoutTabGroups } from './no-tab-groups';

vi.mock('../src/bg/dialogs', () => ({ guardTab: async () => {}, dialogReport: async () => [], bounded: <T>(work: Promise<T>) => work }));
vi.mock('../src/bg/approvals', () => ({ requestApproval: vi.fn(async () => 'allow'), riskSource: vi.fn(async () => null) }));

type State = typeof import('../src/bg/state');
const run = async (
  probe: unknown,
  {
    kept = true,
    names = 2,
    blocked = [] as string[],
    during = undefined as undefined | ((state: State, ids: string[]) => Promise<unknown>),
    onChunk = undefined as undefined | ((state: State, ids: string[]) => Promise<unknown>),
    attached = undefined as unknown,
    onAttach = undefined as undefined | ((state: State, ids: string[]) => Promise<unknown>),
    aged = false,
    slowTarget = false,
    stall = [] as string[],
  } = {},
) => {
  stubBrowserWithoutTabGroups();
  vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://site.test/form' } as any);
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  const state = await import('../src/bg/state');
  await state.settingsItem.setValue({ askBefore: 'changes', allowedDomains: [], blockedDomains: blocked, alwaysSites: [] });
  for (const file of await state.fileStore.list()) await state.fileStore.remove([file.id]);
  const now = Date.now();
  if (aged) vi.spyOn(Date, 'now').mockReturnValue(now - 24 * 60 * 60 * 1000 - 1000);
  await state.fileStore.add([new File(['hello'], 'a.txt'), new File(['xy'], 'b.csv')]);
  if (aged) vi.mocked(Date.now).mockRestore();
  const ids = (await state.fileStore.list()).sort((x, y) => x.name.localeCompare(y.name)).map((f) => f.id).slice(0, names);
  const chunks: unknown[] = [];
  const calls: string[] = [];
  const { requestApproval } = await import('../src/bg/approvals');
  vi.mocked(requestApproval).mockReset().mockImplementation(async () => (await during?.(state, ids), 'allow'));
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ func, args }: any) => {
    calls.push(func.name);
    if (stall.includes(func.name)) return new Promise(() => {});
    if (func.name === 'probeFileInput') return [{ result: probe }];
    if (func.name === 'receiveChunk') return await onChunk?.(state, ids), chunks.push(args), [{ result: kept }];
    if (func.name === 'attachFiles') return await onAttach?.(state, ids), [{ result: attached ?? { accepted: args[2].map((f: { name: string }) => f.name) } }];
    return [{ result: 'https://site.test' }];
  }) as any);
  if (slowTarget)
    vi.mocked(fakeBrowser.tabs.get).mockImplementationOnce(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
      return { id: 5, url: 'https://site.test/form' } as any;
    });
  const upload = (await import('../src/bg/commands/upload')).default;
  const result = upload({ ref: '4', fileIds: ids, tabId: 5 });
  return { result, chunks, calls, upload, ids, left: async () => (await state.fileStore.list()).length };
};
beforeEach(() => vi.restoreAllMocks());

it('attaches after approval, sends the bytes to the approved site and removes the files from Senda', async () => {
  const { result, chunks, left } = await run({ multiple: true });
  await expect(result).resolves.toEqual({ tabId: 5, accepted: ['a.txt', 'b.csv'] });
  const { requestApproval } = await import('../src/bg/approvals');
  expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.stringContaining('a.txt (5 B), b.csv (2 B)') }));
  expect(chunks.map((c: any) => [c[1], c[2], atob(c[3])])).toEqual([
    ['https://site.test', 0, 'hello'],
    ['https://site.test', 1, 'xy'],
  ]);
  expect(await left()).toBe(0);
});

it.each([
  ['two files for a single-file field', { multiple: false }, {}, ErrorCode.INVALID_PARAMS],
  ['no file field near the ref', { error: 'none' }, {}, ErrorCode.INVALID_PARAMS],
  ['the page changing site during the transfer', { multiple: true }, { kept: false }, ErrorCode.ORIGIN_CHANGED],
])('keeps the files on %s', async (_, probe, options, code) => {
  const { result, left } = await run(probe, options);
  await expect(result).rejects.toMatchObject({ code });
  expect(await left()).toBe(2);
});

it.each([
  ['the user removed a file', async (state: State, ids: string[]) => state.fileStore.remove([ids[0]!]), ErrorCode.INVALID_PARAMS, 1],
  ['the site got blocked', async (state: State) => state.settingsItem.setValue({ ...(await state.settingsItem.getValue()), blockedDomains: ['site.test'] }), ErrorCode.DOMAIN_BLOCKED, 2],
  ['the tab left the agent group', async () => (await import('../src/bg/agent-tabs')).untrackAgentTab(5), ErrorCode.DENIED_BY_USER, 2],
])('attaches nothing when, during approval, %s', async (_, during, code, left) => {
  const run_ = await run({ multiple: true }, { during });
  await expect(run_.result).rejects.toMatchObject({ code });
  expect(run_.calls).not.toContain('attachFiles');
  expect(run_.calls).toContain('dropUpload');
  expect(await run_.left()).toBe(left);
});

it('refuses a blocked site before touching the page', async () => {
  const { result, calls } = await run({ multiple: true }, { blocked: ['site.test'] });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.DOMAIN_BLOCKED });
  expect(calls).toEqual([]);
});

it('refuses a second call for a file that is still being attached', async () => {
  let release: (() => void) | undefined;
  const { result, upload, ids } = await run({ multiple: true }, { during: () => new Promise<void>((resolve) => (release = resolve)) });
  await vi.waitFor(() => expect(release).toBeDefined());
  await expect(upload({ ref: '4', fileIds: [ids[0]!], tabId: 5 })).rejects.toThrow('already being attached');
  release!();
  await expect(result).resolves.toMatchObject({ accepted: ['a.txt', 'b.csv'] });
});

it.each([
  ['the user removes a file', async (state: State, ids: string[]) => state.fileStore.remove([ids[0]!]), ErrorCode.INVALID_PARAMS, 1],
  ['the site gets blocked', async (state: State) => state.settingsItem.setValue({ ...(await state.settingsItem.getValue()), blockedDomains: ['site.test'] }), ErrorCode.DOMAIN_BLOCKED, 2],
  ['the tab leaves the agent group', async () => (await import('../src/bg/agent-tabs')).untrackAgentTab(5), ErrorCode.DENIED_BY_USER, 2],
])('attaches nothing when, while the bytes travel, %s', async (_, onChunk, code, left) => {
  const run_ = await run({ multiple: true }, { onChunk });
  await expect(run_.result).rejects.toMatchObject({ code });
  expect(run_.calls).not.toContain('attachFiles');
  expect(await run_.left()).toBe(left);
});

it('puts the files back when the page does not take them', async () => {
  const { result, left } = await run({ multiple: true }, { attached: { error: 'rejected' } });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.INVALID_PARAMS });
  expect(await left()).toBe(2);
});

it('attaches nothing once a file is past 24 hours, even before the purge runs', async () => {
  const { result, calls, left } = await run({ multiple: true }, { aged: true });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.INVALID_PARAMS });
  expect(calls).not.toContain('attachFiles');
  expect(await left()).toBe(2);
});

it('a removal during the attach waits for it, and a failed list refresh is not reported as a failure', async () => {
  let removal: Promise<void> | undefined;
  let removedEarly = false;
  const { result, left } = await run({ multiple: true }, {
    onAttach: async (state, ids) => {
      removal = state.fileStore.remove([ids[0]!]).then(() => void (removedEarly = !attachedYet));
      await new Promise((resolve) => setTimeout(resolve, 300));
      vi.spyOn(state.filesChangedItem, 'setValue').mockRejectedValueOnce(new Error('quota'));
    },
  });
  let attachedYet = false;
  const attached = await result.then((r) => ((attachedYet = true), r));
  expect(attached).toEqual({ tabId: 5, accepted: ['a.txt', 'b.csv'] });
  await removal;
  expect(removedEarly).toBe(false);
  expect(await left()).toBe(0);
});

it('a removal that starts just before the final step wins: nothing reaches the page', async () => {
  let removal: Promise<void> | undefined;
  const { result, calls, left } = await run({ multiple: true }, {
    onChunk: async (state, ids) => void (removal ??= state.fileStore.remove([ids[0]!])),
  });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.INVALID_PARAMS });
  await removal;
  expect(calls).not.toContain('attachFiles');
  expect(await left()).toBe(1);
});

it('stops before the page once the time budget is spent during the transfer', async () => {
  const later = Date.now() + 200_000;
  const { result, calls, left } = await run({ multiple: true }, { onChunk: async () => vi.spyOn(Date, 'now').mockReturnValue(later) });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
  expect(calls).not.toContain('attachFiles');
  expect(await left()).toBe(2);
});

it('a page that never confirms the attach releases the files lock and says the page may have them', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { result, left, ids } = await run({ multiple: true }, { onAttach: () => new Promise(() => {}) });
    const settled = expect(result).rejects.toMatchObject({ code: ErrorCode.TIMEOUT, message: expect.stringContaining('may already have') });
    await vi.advanceTimersByTimeAsync(12_000);
    await settled;
    expect(await left()).toBe(2);
    const { fileStore } = await import('../src/bg/state');
    await fileStore.remove([ids[0]!]);
    expect(await left()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('a failed list refresh does not fail adding files', async () => {
  const { fileStore, filesChangedItem } = await import('../src/bg/state');
  vi.spyOn(filesChangedItem, 'setValue').mockRejectedValueOnce(new Error('quota'));
  const before = (await fileStore.list()).length;
  await expect(fileStore.add([new File(['z'], 'z.txt')])).resolves.toBeUndefined();
  expect((await fileStore.list()).length).toBe(before + 1);
});

it('counts the time spent finding the tab against the budget', async () => {
  const { result, calls, left } = await run({ multiple: true }, { slowTarget: true });
  await expect(result).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
  expect(calls).not.toContain('attachFiles');
  expect(await left()).toBe(2);
});

it('reports a stalled transfer in time even when the cleanup stalls too, and frees the files', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const stall = ['receiveChunk', 'dropUpload'];
    const { result, upload, ids } = await run({ multiple: true }, { stall });
    const settled = expect(result).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
    await vi.advanceTimersByTimeAsync(116_000);
    await settled;
    stall.length = 0;
    await expect(upload({ ref: '4', fileIds: [ids[0]!], tabId: 5 })).resolves.toMatchObject({ accepted: ['a.txt'] });
  } finally {
    vi.useRealTimers();
  }
});
