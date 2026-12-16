// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ErrorCode } from '@senda/protocol';
import { stubBrowserWithoutTabGroups } from './no-tab-groups';
import { clickRef, pressKeyRef, typeRef } from '../src/injected/actions';
import { frameInfo } from '../src/injected/snapshot';

vi.mock('../src/bg/dialogs', () => ({ guardTab: async () => {}, dialogReport: async () => [], bounded: <T>(work: Promise<T>) => work }));
vi.mock('../src/bg/approvals', () => ({ requestApproval: vi.fn(async () => 'allow'), riskSource: vi.fn(async () => null) }));

beforeEach(() => vi.restoreAllMocks());
const startUrl = location.href;
// Cases below fake the document's site; put the real one back.
afterEach(() => {
  delete (window as any).origin;
  (window as any).happyDOM.setURL(startUrl);
});

const cases = ['click', 'type', 'select', 'press_key'].flatMap((action) => ['other site', 'closed tab', 'page script'].map((change) => [action, change]));
it.each(cases)('%s aborts after approval on %s', async (action, change) => {
  stubBrowserWithoutTabGroups();
  const get = vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://example.com/' } as any);
  const execute = vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation(async ({ func }: any) => {
    if (func?.name === 'probeKeyTarget') return [{ result: { missing: false, focusFailed: false, label: '', formField: true } }] as any;
    // The page navigated right after the tab check, so the action script itself sees another origin.
    if (['clickRef', 'typeRef', 'pressKeyRef'].includes(func?.name)) return [{ result: 'ORIGIN_CHANGED' }] as any;
    return [{ result: action === 'click' ? 'Send' : { ok: true } }] as any;
  });
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  const state = await import('../src/bg/state');
  await state.settingsItem.setValue({ askBefore: 'everything', allowedDomains: [], blockedDomains: [], alwaysSites: [] });
  const approval = await import('../src/bg/approvals');
  vi.mocked(approval.requestApproval).mockImplementationOnce(async () => {
    if (change === 'other site') get.mockResolvedValue({ id: 5, url: 'https://other.test/' } as any);
    if (change === 'closed tab') get.mockRejectedValue(new Error('No tab with id: 5'));
    return 'allow';
  });
  const commands: Record<string, () => Promise<unknown>> = {
    click: async () => (await import('../src/bg/commands/click')).default({ ref: '1', tabId: 5 }),
    type: async () => (await import('../src/bg/commands/type')).default({ ref: '1', text: 'x', tabId: 5 }),
    select: async () => (await import('../src/bg/commands/select')).default({ ref: '1', value: 'x', tabId: 5 }),
    press_key: async () => (await import('../src/bg/commands/press-key')).default({ key: 'Enter', tabId: 5 }),
  };
  await expect(commands[action]!()).rejects.toMatchObject({ code: ErrorCode.ORIGIN_CHANGED });
  if (change === 'page script') expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: expect.arrayContaining(['https://example.com']) }));
  else expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({ files: ['/runner.js'] }));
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
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ func: expect.objectContaining({ name: 'clickRef' }), args: ['1', 'https://example.com', expect.any(String), false] }));
});

it('never treats two opaque ("null") origins as the same site', async () => {
  stubBrowserWithoutTabGroups();
  vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'data:text/html,<button>Send</button>' } as any);
  const execute = vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation(async () => [{ result: 'Send' }] as any);
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  await (await import('../src/bg/state')).settingsItem.setValue({ askBefore: 'everything', allowedDomains: [], blockedDomains: [], alwaysSites: [] });
  await expect((await import('../src/bg/commands/click')).default({ ref: '1', tabId: 5 })).rejects.toMatchObject({ code: ErrorCode.ORIGIN_CHANGED });
  expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({ files: ['/runner.js'] }));
  Object.defineProperty(window, 'origin', { value: 'null', configurable: true });
  document.body.innerHTML = '<button data-senda-ref="1">Send</button>';
  expect(clickRef('1', 'null')).toBe('ORIGIN_CHANGED');
});

it.each([
  ['clickRef', () => clickRef('1', 'https://other.test')],
  ['typeRef', () => typeRef('1', 'x', false, false, 'https://other.test')],
  ['pressKeyRef', () => pressKeyRef('Enter', 'm', 'https://other.test')],
])('%s does nothing in a document of another origin', async (_, run) => {
  (globalThis as any).__sendaInput = { realClick: vi.fn(), markAction: vi.fn(), typeText: vi.fn(), pressKeyAction: vi.fn() };
  document.body.innerHTML = '<input data-senda-ref="1">';
  (globalThis as any).__sendaKeyTargets = { m: document.querySelector('input') };
  expect(await run()).toBe('ORIGIN_CHANGED');
  expect(Object.values((globalThis as any).__sendaInput).some((f: any) => f.mock.calls.length)).toBe(false);
});

it.each([
  ['srcdoc', 'about:srcdoc', 'https://site.test', 'https://site.test/'],
  ['blob', 'blob:https://site.test/0b1c', 'https://site.test', 'https://site.test/'],
  ['sandboxed', 'https://widget.test/form', 'null', 'https://widget.test/form'],
])('frameInfo reports the site a %s frame really runs as', (_, href, origin, url) => {
  (window as any).happyDOM.setURL(href);
  Object.defineProperty(window, 'origin', { value: origin, configurable: true });
  expect(frameInfo()).toMatchObject({ origin, url });
});
