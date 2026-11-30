import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './fixtures';

const call = async (mcp: Client, name: string, args: Record<string, unknown>) => {
  const result = await mcp.callTool({ name, arguments: args });
  const [first] = result.content as { text: string }[];
  return { error: result.isError ? first?.text : undefined, data: result.isError ? {} : JSON.parse(first?.text ?? '{}') };
};
const snapshot = async (mcp: Client, fixtureUrl: string) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/frames.html` } });
  let text = '';
  await expect.poll(async () => (text = String((await call(mcp, 'browser_snapshot', {})).data.snapshot)).includes('Srcdoc button')).toBe(true);
  return text;
};

test('snapshot shows each frame as an indented block with refs unique across frames', async ({ mcp, fixtureUrl }) => {
  const text = await snapshot(mcp, fixtureUrl);
  const same = new URL(fixtureUrl).origin;
  const cross = same.replace('127.0.0.1', 'localhost');
  expect(text).toContain(`[1] button "Top button"\n[iframe ${same}]\n  [2] input "Name"`);
  expect(text).toContain(`[iframe ${cross}]\n  p: Outer widget\n  [iframe ${cross}]\n    [5] input "Name"`);
  expect(text).toContain(`[iframe ${same}]\n  [8] button "Srcdoc button"`);
  const refs = [...text.matchAll(/\[(\d+)\]/g)].map((m) => m[1]);
  expect(new Set(refs).size).toBe(refs.length);
});

test('type, select and click inside a nested cross-origin frame after a card naming the frame site', async ({ context, mcp, fixtureUrl }) => {
  const text = await snapshot(mcp, fixtureUrl);
  const ref = (name: string) => text.split(`[iframe ${new URL(fixtureUrl).origin.replace('127.0.0.1', 'localhost')}]`)[2]!.match(new RegExp(`\\[(\\d+)\\] ${name}`))![1];
  const tab = context.pages().find((page) => page.url().endsWith('/site/frames.html'))!;
  const nested = tab.frames().find((f) => f.parentFrame()?.url().endsWith('/frame-outer.html'))!;
  expect((await call(mcp, 'browser_type', { ref: ref('input'), text: 'Ana' })).error).toBeUndefined();
  expect((await call(mcp, 'browser_select', { ref: ref('select'), value: 'Blue' })).error).toBeUndefined();
  await expect(nested.locator('input')).toHaveValue('Ana');
  await expect(nested.locator('select')).toHaveValue('Blue');
  const click = call(mcp, 'browser_click', { ref: ref('button "Send"') });
  const card = tab.locator('senda-approval');
  const host = new URL(fixtureUrl).host;
  await expect(card.getByText(`on ${host.replace('127.0.0.1', 'localhost')} (inside ${host})`)).toBeVisible();
  await expect(nested.locator('senda-approval .hl')).toHaveCount(1);
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await click).error).toBeUndefined();
  await expect(nested.locator('#status')).toHaveText('Sent');
});

test('a ref in a frame that reloaded asks for a new snapshot', async ({ context, mcp, fixtureUrl }) => {
  const text = await snapshot(mcp, fixtureUrl);
  const ref = text.match(/\[iframe [^\]]+\]\n {2}\[(\d+)\] input "Name"/)![1];
  const tab = context.pages().find((page) => page.url().endsWith('/site/frames.html'))!;
  await tab.frame({ url: /frame-form\.html$/ })!.evaluate(() => location.reload());
  await expect.poll(async () => (await call(mcp, 'browser_type', { ref, text: 'x' })).error).toContain('frame that reloaded');
});

test('type, select and click in a same-origin frame', async ({ context, mcp, fixtureUrl }) => {
  const text = await snapshot(mcp, fixtureUrl);
  const block = text.split(`[iframe ${new URL(fixtureUrl).origin}]`)[1]!;
  const ref = (name: string) => block.match(new RegExp(`\\[(\\d+)\\] ${name}`))![1];
  const tab = context.pages().find((page) => page.url().endsWith('/site/frames.html'))!;
  const same = tab.frames().find((f) => f.parentFrame() === tab.mainFrame() && f.url().endsWith('/frame-form.html'))!;
  expect((await call(mcp, 'browser_type', { ref: ref('input'), text: 'Luis' })).error).toBeUndefined();
  expect((await call(mcp, 'browser_select', { ref: ref('select'), value: 'Blue' })).error).toBeUndefined();
  const click = call(mcp, 'browser_click', { ref: ref('button "Send"') });
  await tab.locator('senda-approval').getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await click).error).toBeUndefined();
  await expect(same.locator('input')).toHaveValue('Luis');
  await expect(same.locator('select')).toHaveValue('Blue');
  await expect(same.locator('#status')).toHaveText('Sent');
});

test('typing in a nested frame waits for approval; a frame replaced meanwhile is left untouched', async ({ context, mcp, fixtureUrl, openSidepanel }) => {
  const panel = await openSidepanel();
  await panel.getByText('Settings', { exact: true }).click();
  await panel.getByRole('radio', { name: /Every click or typing/ }).check();
  const text = await snapshot(mcp, fixtureUrl);
  const ref = (name: string) => text.split(`[iframe ${new URL(fixtureUrl).origin.replace('127.0.0.1', 'localhost')}]`)[2]!.match(new RegExp(`\\[(\\d+)\\] ${name}`))![1];
  const tab = context.pages().find((page) => page.url().endsWith('/site/frames.html'))!;
  const nested = () => tab.frames().find((f) => f.parentFrame()?.url().endsWith('/frame-outer.html'))!;
  const card = tab.locator('senda-approval');
  const typing = call(mcp, 'browser_type', { ref: ref('input'), text: 'Ana' });
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await typing).error).toBeUndefined();
  await expect(nested().locator('input')).toHaveValue('Ana');
  const click = call(mcp, 'browser_click', { ref: ref('button "Send"') });
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await nested().evaluate(() => location.reload());
  await expect.poll(() => nested().locator('input').inputValue().catch(() => 'reloading')).toBe('');
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await click).error).toBeTruthy();
  await expect(nested().locator('#status')).toHaveText('');
});
