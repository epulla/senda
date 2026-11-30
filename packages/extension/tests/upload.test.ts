import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ErrorCode } from '@senda/protocol';
import { stubBrowserWithoutTabGroups } from './no-tab-groups';

vi.mock('../src/bg/approvals', () => ({ requestApproval: vi.fn(async () => 'allow'), riskSource: vi.fn(async () => null) }));

const run = async (probe: unknown, { kept = true, names = 2 } = {}) => {
  stubBrowserWithoutTabGroups();
  vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://site.test/form' } as any);
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  const state = await import('../src/bg/state');
  await state.settingsItem.setValue({ askBefore: 'changes', allowedDomains: [], blockedDomains: [], alwaysSites: [] });
  for (const file of await state.fileStore.list()) await state.fileStore.remove([file.id]);
  await state.fileStore.add([new File(['hello'], 'a.txt'), new File(['xy'], 'b.csv')]);
  const ids = (await state.fileStore.list()).sort((x, y) => x.name.localeCompare(y.name)).map((f) => f.id).slice(0, names);
  const chunks: unknown[] = [];
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ func, args }: any) => {
    if (func.name === 'probeFileInput') return [{ result: probe }];
    if (func.name === 'receiveChunk') return chunks.push(args), [{ result: kept }];
    if (func.name === 'attachFiles') return [{ result: { accepted: args[2].map((f: { name: string }) => f.name) } }];
    return [{ result: 'https://site.test' }];
  }) as any);
  const result = (await import('../src/bg/commands/upload')).default({ ref: '4', fileIds: ids, tabId: 5 });
  return { result, chunks, left: async () => (await state.fileStore.list()).length };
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
