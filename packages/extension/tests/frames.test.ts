import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ErrorCode } from '@senda/protocol';
import { stubBrowserWithoutTabGroups } from './no-tab-groups';

vi.mock('../src/bg/approvals', () => ({ requestApproval: vi.fn(async () => 'allow'), riskSource: vi.fn(async () => null), noteExternal: vi.fn() }));

const frame = (frameId: number, documentId: string, path: number[], origin: string) => ({ frameId, documentId, path, origin, url: `${origin}/` });
const setup = async () => {
  stubBrowserWithoutTabGroups();
  vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 5, url: 'https://site.test/', status: 'complete' } as any);
  (await import('../src/bg/agent-tabs')).trackAgentTab(5);
  const state = await import('../src/bg/state');
  await state.settingsItem.setValue({ askBefore: 'never', allowedDomains: [], blockedDomains: ['blocked.test'], alwaysSites: [] });
  return state;
};
beforeEach(() => vi.restoreAllMocks());

it('stitches nested frames under their markers with refs numbered after every earlier frame', async () => {
  const state = await setup();
  const frames = [
    frame(0, 'top', [], 'https://site.test'),
    frame(7, 'widget', [0], 'https://widget.test'),
    frame(9, 'inner', [0, 0], 'https://inner.test'),
    frame(8, 'ads', [1], 'https://blocked.test'),
  ];
  const last: Record<string, number> = { top: 2, widget: 4, inner: 5 };
  const texts: Record<string, string> = {
    top: '[1] button "Top"\n\u0000frame:0\n\u0000frame:1\n[2] link "End"',
    widget: '[3] input "Name"\n\u0000frame:0\n[4] button "Save"',
    inner: '[5] checkbox "Agree"',
  };
  const offsets: Record<string, unknown> = {};
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ target, func, args }: any) => {
    const doc = target.documentIds?.[0] ?? 'top';
    if (func.name === 'settleDom') return [{ result: false }];
    if (func.name === 'snapshotPage') return (offsets[doc] = args[1]), [{ result: texts[doc] }];
    if (target.allFrames) return frames.map((f) => ({ frameId: f.frameId, documentId: f.documentId, result: { ...f, lastRef: last[f.documentId] } }));
    return [{ result: { ...frames.find((f) => f.documentId === doc), lastRef: last[doc] } }];
  }) as any);
  const { snapshot } = await (await import('../src/bg/commands/snapshot')).default({ tabId: 5 });
  expect(snapshot).toContain(
    '[1] button "Top"\n[iframe https://widget.test]\n  [3] input "Name"\n  [iframe https://inner.test]\n    [5] checkbox "Agree"\n  [4] button "Save"\n[iframe https://blocked.test] (blocked)\n[2] link "End"',
  );
  expect(offsets).toEqual({ top: undefined, widget: 2, inner: 4 });
  expect((await state.refFramesItem.getValue())[5]!.map((f) => [f.documentId, f.first, f.last])).toEqual([
    ['top', 1, 2],
    ['widget', 3, 4],
    ['inner', 5, 5],
  ]);
});

const commands: Record<string, () => Promise<unknown>> = {
  click: async () => (await import('../src/bg/commands/click')).default({ ref: '3', tabId: 5 }),
  type: async () => (await import('../src/bg/commands/type')).default({ ref: '3', text: 'x', tabId: 5 }),
  select: async () => (await import('../src/bg/commands/select')).default({ ref: '3', value: 'x', tabId: 5 }),
  press_key: async () => (await import('../src/bg/commands/press-key')).default({ key: 'Tab', ref: '3', tabId: 5 }),
};
it.each(Object.keys(commands).flatMap((name) => [[name, 'live'], [name, 'reloaded']]))('%s runs in the frame owning the ref (%s)', async (name, frameState) => {
  const state = await setup();
  await state.refFramesItem.setValue({ 5: [{ ...frame(0, 'top', [], 'https://site.test'), first: 1, last: 2 }, { ...frame(7, 'widget', [0], 'https://widget.test'), first: 3, last: 4 }] });
  const targets: unknown[] = [];
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ target, func }: any) => {
    targets.push(target);
    if (frameState === 'reloaded') throw new Error('No document with id widget');
    if (func?.name === 'probeKeyTarget') return [{ result: { missing: false, focusFailed: false, label: '', formField: false } }];
    if (func?.name === 'pressKeyRef') return [{ result: 'input' }];
    return [{ result: func?.name === 'typeRef' ? { ok: true, selected: ['x'] } : func?.name === 'clickRef' ? {} : 'Name' }];
  }) as any);
  if (frameState === 'reloaded') await expect(commands[name]!()).rejects.toMatchObject({ code: ErrorCode.REF_NOT_FOUND, message: expect.stringContaining('frame that reloaded') });
  else await commands[name]!();
  expect(targets.length).toBeGreaterThan(0);
  expect(targets.every((t) => JSON.stringify(t) === JSON.stringify({ tabId: 5, documentIds: ['widget'] }))).toBe(true);
});

it.each([
  ['site.test', true],
  ['widget.test', false],
])('approval for a frame ref uses the frame site (always-allowed: %s → card %s)', async (always, card) => {
  const state = await setup();
  await state.settingsItem.setValue({ askBefore: 'changes', allowedDomains: [], blockedDomains: [], alwaysSites: [always] });
  await state.refFramesItem.setValue({ 5: [{ ...frame(7, 'widget', [0], 'https://widget.test'), first: 3, last: 4 }] });
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ func }: any) => [
    { result: func?.name === 'clickRef' ? {} : func ? (func.toString().includes('location.origin') ? 'https://widget.test' : 'Pay') : undefined },
  ]) as any);
  const { requestApproval } = await import('../src/bg/approvals');
  vi.mocked(requestApproval).mockClear();
  await (await import('../src/bg/commands/click')).default({ ref: '3', tabId: 5 });
  if (!card) return expect(requestApproval).not.toHaveBeenCalled();
  expect(requestApproval).toHaveBeenCalledWith(
    expect.objectContaining({ host: 'widget.test', url: 'https://widget.test/', frame: { frameId: 7, documentId: 'widget', pageHost: 'site.test' }, summary: expect.stringContaining('widget.test (inside site.test)') }),
  );
});
