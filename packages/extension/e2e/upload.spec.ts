import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const call = async (mcp: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await mcp.callTool({ name, arguments: args });
  const [first] = result.content as { text: string }[];
  return { error: result.isError ? first?.text : undefined, data: result.isError ? undefined : JSON.parse(first?.text ?? 'null') };
};
// Adds files through the side panel picker (and turns on "ask before every change" when asked), then opens the fixture page.
const setup = async (mcp: Client, panel: Page, fixtureUrl: string, files: Record<string, string>, ask = false) => {
  if (ask) {
    await panel.getByText('Settings', { exact: true }).click();
    await panel.getByRole('radio', { name: /Every click or typing/ }).check();
  }
  await panel.locator('input[type=file][multiple]').setInputFiles(Object.entries(files).map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })));
  for (const name of Object.keys(files)) await expect(panel.getByText(name, { exact: true })).toBeVisible();
  const ids = Object.fromEntries((await call(mcp, 'browser_files')).data.map((f: { id: string; name: string }) => [f.name, f.id]));
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/upload.html` } });
  let text = '';
  await expect.poll(async () => (text = String((await call(mcp, 'browser_snapshot')).data?.snapshot)).includes('Frame file')).toBe(true);
  const ref = (pattern: string) => text.match(new RegExp(`\\[(\\d+)\\] ${pattern}`))![1]!;
  return { ids, ref };
};
const page = (context: { pages: () => Page[] }) => context.pages().find((p) => p.url().endsWith('/site/upload.html'))!;

test('attaches one file, several files and a file behind a button; attached files leave Senda', async ({ context, mcp, fixtureUrl, openSidepanel }) => {
  const panel = await openSidepanel();
  const { ids, ref } = await setup(mcp, panel, fixtureUrl, { 'a.txt': 'hello', 'b.txt': 'xy', 'c.txt': 'abc', 'd.txt': 'd' });
  const tab = page(context);
  expect(ref('input "Many" \\(file\\)')).toBeTruthy();
  expect((await call(mcp, 'browser_upload', { ref: ref('input "Single" \\(file\\)'), fileIds: [ids['a.txt'], ids['b.txt']] })).error).toContain('takes one file');
  expect((await call(mcp, 'browser_upload', { ref: ref('input "Single" \\(file\\)'), fileIds: [ids['a.txt']] })).data.accepted).toEqual(['a.txt']);
  await expect(tab.locator('#out')).toHaveText('a.txt:5');
  expect((await call(mcp, 'browser_upload', { ref: ref('input "Many" \\(file\\)'), fileIds: [ids['b.txt'], ids['c.txt']] })).data.accepted).toEqual(['b.txt', 'c.txt']);
  await expect(tab.locator('#out')).toHaveText('b.txt:2,c.txt:3');
  expect((await call(mcp, 'browser_upload', { ref: ref('button "Attach timesheet"'), fileIds: [ids['d.txt']] })).data.accepted).toEqual(['d.txt']);
  await expect(tab.locator('#out')).toHaveText('d.txt:1');
  expect((await call(mcp, 'browser_files')).data).toEqual([]);
  await expect(panel.getByText('No files yet.', { exact: false })).toBeVisible();
});

test('asks first; a denied card or a page that changed site attaches nothing and keeps the file', async ({ context, mcp, fixtureUrl, openSidepanel }) => {
  const panel = await openSidepanel();
  const { ids, ref } = await setup(mcp, panel, fixtureUrl, { 'report.txt': 'secret' }, true);
  const tab = page(context);
  const single = ref('input "Single" \\(file\\)');
  let upload = call(mcp, 'browser_upload', { ref: single, fileIds: [ids['report.txt']] });
  const card = tab.locator('senda-approval');
  await expect(card.getByText(`attach report.txt (6 B) on ${new URL(fixtureUrl).host}`)).toBeVisible();
  await card.getByRole('button', { name: 'Deny', exact: true }).click();
  expect((await upload).error).toContain('denied');
  upload = call(mcp, 'browser_upload', { ref: single, fileIds: [ids['report.txt']] });
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await tab.goto(fixtureUrl.replace('127.0.0.1', 'localhost') + '/site/upload.html');
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await upload).error).toContain('ORIGIN_CHANGED');
  await expect(page(context).locator('#out')).toHaveText('');
  expect((await call(mcp, 'browser_files')).data).toHaveLength(1);
});

test('attaches inside a cross-origin iframe after a card naming the frame site', async ({ context, mcp, fixtureUrl, openSidepanel }) => {
  const panel = await openSidepanel();
  const { ids, ref } = await setup(mcp, panel, fixtureUrl, { 'frame.txt': 'f' }, true);
  const tab = page(context);
  const upload = call(mcp, 'browser_upload', { ref: ref('input "Frame file" \\(file\\)'), fileIds: [ids['frame.txt']] });
  const host = new URL(fixtureUrl).host;
  const card = tab.locator('senda-approval');
  await expect(card.getByText(`on ${host.replace('127.0.0.1', 'localhost')} (inside ${host})`)).toBeVisible();
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await upload).data.accepted).toEqual(['frame.txt']);
  await expect(tab.frame({ url: /upload-frame\.html$/ })!.locator('#out')).toHaveText('frame.txt:1');
});
