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
// executeScript answers per document: snapshotPage returns texts[doc] (recording its offset), frameInfo returns the frame.
const mockFrames = (frames: ReturnType<typeof frame>[], last: Record<string, number>, texts: Record<string, string>) => {
  const offsets: Record<string, unknown> = {};
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ target, func, args }: any) => {
    const doc = target.documentIds?.[0] ?? 'top';
    if (func.name === 'settleDom') return [{ result: false }];
    if (func.name === 'snapshotPage') return (offsets[doc] = args[1]), [{ result: texts[doc] }];
    if (target.allFrames) return frames.map((f) => ({ frameId: f.frameId, documentId: f.documentId, result: { ...f, lastRef: last[f.documentId] } }));
    return [{ result: { ...frames.find((f) => f.documentId === doc), lastRef: last[doc] } }];
  }) as any);
  return offsets;
};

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
  const offsets = mockFrames(frames, last, texts);
  const { snapshot } = await (await import('../src/bg/commands/snapshot')).default({ tabId: 5 });
  expect(snapshot).toContain(
    '[1] button "Top"\n[iframe https://widget.test]\n  [3] input "Name"\n  [iframe https://inner.test]\n    [5] checkbox "Agree"\n  [4] button "Save"\n[iframe https://blocked.test] (blocked)\n[2] link "End"',
  );
  expect(offsets).toEqual({ top: undefined, widget: 2, inner: 4 });
  // Each frame's text is noted as read from its own site, the top page without its frames' text.
  const { noteExternal } = await import('../src/bg/approvals');
  expect(vi.mocked(noteExternal).mock.calls.slice(-3)).toEqual([
    ['site.test', '[1] button "Top"\n\n\n[2] link "End"'],
    ['widget.test', '[3] input "Name"\n\n[4] button "Save"'],
    ['inner.test', '[5] checkbox "Agree"'],
  ]);
  expect((await state.refFramesItem.getValue())[5]!.map((f) => [f.documentId, ...f.ranges[0]!])).toEqual([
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
  await state.refFramesItem.setValue({ 5: [{ ...frame(0, 'top', [], 'https://site.test'), ranges: [[1, 2]] }, { ...frame(7, 'widget', [0], 'https://widget.test'), ranges: [[3, 4]] }] });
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
  await state.refFramesItem.setValue({ 5: [{ ...frame(7, 'widget', [0], 'https://widget.test'), ranges: [[3, 4]] }] });
  vi.spyOn(fakeBrowser.scripting, 'executeScript').mockImplementation((async ({ func }: any) => [
    { result: func?.name === 'clickRef' ? {} : func ? (func.toString().includes('self.origin') ? 'https://widget.test' : 'Pay') : undefined },
  ]) as any);
  const { requestApproval } = await import('../src/bg/approvals');
  vi.mocked(requestApproval).mockClear();
  await (await import('../src/bg/commands/click')).default({ ref: '3', tabId: 5 });
  if (!card) return expect(requestApproval).not.toHaveBeenCalled();
  expect(requestApproval).toHaveBeenCalledWith(
    expect.objectContaining({ host: 'widget.test', url: 'https://widget.test/', frame: { frameId: 7, documentId: 'widget', pageHost: 'site.test' }, summary: expect.stringContaining('widget.test (inside site.test)') }),
  );
});

it('finds a frame that sits only inside inline text and puts it after the page text', async () => {
  await setup();
  mockFrames([frame(0, 'top', [], 'https://site.test'), frame(7, 'widget', [0], 'https://widget.test')], { top: 1, widget: 2 }, {
    top: 'row: [1] button "Top" |',
    widget: '[2] input "Name"',
  });
  const { snapshot } = await (await import('../src/bg/commands/snapshot')).default({ tabId: 5 });
  expect(snapshot).toContain('row: [1] button "Top" |\n[iframe https://widget.test]\n  [2] input "Name"');
});

it('a scoped read numbers new elements above every issued ref, so old refs keep their frame', async () => {
  const state = await setup();
  await state.refFramesItem.setValue({
    5: [
      { ...frame(0, 'top', [], 'https://site.test'), ranges: [[1, 2]] },
      { ...frame(7, 'widget', [0], 'https://widget.test'), ranges: [[3, 4]] },
      { ...frame(9, 'inner', [0, 0], 'https://inner.test'), ranges: [[5, 5]] },
    ],
  });
  const offsets = mockFrames([frame(7, 'widget', [0], 'https://widget.test')], { widget: 7 }, { widget: '[3] input "Name"\n[6] button "New"' });
  await (await import('../src/bg/commands/snapshot')).default({ ref: '3', tabId: 5 });
  expect(offsets).toEqual({ widget: 5 });
  expect((await state.refFramesItem.getValue())[5]!.map((f) => [f.documentId, f.ranges])).toEqual([
    ['top', [[1, 2]]],
    ['widget', [[3, 4], [6, 7]]],
    ['inner', [[5, 5]]],
  ]);
  const { resolveRef } = await import('../src/bg/commands/shared');
  expect((await resolveRef(5, '5')).frame).toMatchObject({ documentId: 'inner' });
  expect((await resolveRef(5, '6')).frame).toMatchObject({ documentId: 'widget' });
});

it.each([
  ['a sandboxed frame', { origin: 'null', url: 'https://widget.test/' }, 'widget.test', ErrorCode.DENIED_BY_USER],
  ['a frame whose site is blocked', { origin: 'https://blocked.test', url: 'https://blocked.test/' }, 'blocked.test', ErrorCode.DOMAIN_BLOCKED],
  ['a frame id now showing another site (no document id)', { documentId: undefined }, 'other.test', ErrorCode.REF_NOT_FOUND],
])('refuses %s before running anything there', async (_, overrides, live, code) => {
  const state = await setup();
  await state.refFramesItem.setValue({ 5: [{ ...frame(7, 'widget', [0], 'https://widget.test'), ...overrides, ranges: [[3, 4]] }] });
  const execute = vi.spyOn(fakeBrowser.scripting, 'executeScript').mockResolvedValue([{ result: `https://${live}` }] as any);
  await expect((await import('../src/bg/commands/click')).default({ ref: '3', tabId: 5 })).rejects.toMatchObject({ code });
  expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({ files: ['/runner.js'] }));
});
