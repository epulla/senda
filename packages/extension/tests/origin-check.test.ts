import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ErrorCode } from '@senda/protocol';
import { stubBrowserWithoutTabGroups } from './no-tab-groups';

vi.mock('../src/bg/approvals', () => ({ requestApproval: vi.fn(async () => 'allow'), riskSource: vi.fn(async () => null) }));

beforeEach(() => vi.restoreAllMocks());

it.each(['click', 'type', 'select', 'press_key'])('%s aborts when approval waits through an origin change', async (action) => {
  stubBrowserWithoutTabGroups();
  const get = vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://example.com/' } as any);
  const execute = vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation(async ({ func }: any) => {
    if (func.name === 'probeKeyTarget') return [{ result: { missing: false, focusFailed: false, label: '', formField: true } }] as any;
    return [{ result: action === 'click' ? 'Send' : { ok: true } }] as any;
  });
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  const state = await import('../src/bg/state');
  await state.settingsItem.setValue({ askBefore: 'everything', allowedDomains: [], blockedDomains: [], alwaysSites: [] });
  const approval = await import('../src/bg/approvals');
  vi.mocked(approval.requestApproval).mockImplementationOnce(async () => {
    get.mockResolvedValue({ id: 5, url: 'https://other.test/' } as any);
    return 'allow';
  });
  const commands: Record<string, () => Promise<unknown>> = {
    click: async () => (await import('../src/bg/commands/click')).default({ ref: '1', tabId: 5 }),
    type: async () => (await import('../src/bg/commands/type')).default({ ref: '1', text: 'x', tabId: 5 }),
    select: async () => (await import('../src/bg/commands/select')).default({ ref: '1', value: 'x', tabId: 5 }),
    press_key: async () => (await import('../src/bg/commands/press-key')).default({ key: 'Enter', tabId: 5 }),
  };
  await expect(commands[action]!()).rejects.toMatchObject({ code: ErrorCode.ORIGIN_CHANGED });
  expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({ files: ['/runner.js'] }));
});

it('allows same-origin navigation to another path', async () => {
  stubBrowserWithoutTabGroups();
  const get = vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://example.com/next' } as any);
  const execute = vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation(async ({ func }: any) =>
    [{ result: func?.name === 'clickRef' ? { ok: true } : 'Send' }] as any);
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  await (await import('../src/bg/state')).settingsItem.setValue({ askBefore: 'everything', allowedDomains: [], blockedDomains: [], alwaysSites: [] });
  const approval = await import('../src/bg/approvals');
  vi.mocked(approval.requestApproval).mockImplementationOnce(async () => {
    get.mockResolvedValue({ id: 5, url: 'https://example.com/next/path' } as any);
    return 'allow';
  });
  await expect((await import('../src/bg/commands/click')).default({ ref: '1', tabId: 5 })).resolves.toMatchObject({ tabId: 5 });
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ func: expect.any(Function), args: ['1'] }));
});
