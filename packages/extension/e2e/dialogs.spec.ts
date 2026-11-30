import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './fixtures';

const call = async (mcp: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await mcp.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  return result.isError ? { error: text } : JSON.parse(text);
};
const open = async (mcp: Client, url: string) => {
  await call(mcp, 'browser_navigate', { url });
  const { snapshot } = await call(mcp, 'browser_snapshot');
  return (name: string) => String(snapshot).match(new RegExp(`\\[(\\d+)\\] button "${name}"`))![1]!;
};

test('a click that opens confirm returns at once with the confirm cancelled, and accepts it only after approval', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  const tab = context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!;
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana') })).toMatchObject({ dialogs: [{ type: 'confirm', message: expect.stringContaining('Drop Ana?'), answer: 'cancelled' }] });
  await expect(tab.locator('#out')).toHaveText('kept');
  const accept = call(mcp, 'browser_click', { ref: ref('Drop Ana'), dialog: 'accept' });
  const card = tab.locator('senda-approval');
  await expect(card.getByText('Drop Ana?')).toBeVisible();
  await expect(card.getByRole('button', { name: /^Always/ })).toHaveCount(0);
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect(await accept).toMatchObject({ dialogs: [{ type: 'confirm', message: expect.stringContaining('Drop Ana?'), answer: 'accepted' }] });
  await expect(tab.locator('#out')).toHaveText('dropped');
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana') })).toMatchObject({ dialogs: [{ answer: 'cancelled' }] });
});

test('alert is answered OK, prompt takes dialogText once approved, and a later confirm shows up on the next command', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  const tab = context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!;
  expect(await call(mcp, 'browser_click', { ref: ref('Note') })).toMatchObject({ dialogs: [{ type: 'alert', message: expect.stringContaining('Noted'), answer: 'ok' }] });
  await expect(tab.locator('#out')).toHaveText('alerted');
  expect((await call(mcp, 'browser_click', { ref: ref('Note'), dialog: 'accept' })).error).toContain('No cancelled confirm or prompt');
  expect(await call(mcp, 'browser_click', { ref: ref('Rename') })).toMatchObject({ dialogs: [{ type: 'prompt', answer: 'cancelled' }] });
  await expect(tab.locator('#out')).toHaveText('name: null');
  expect((await call(mcp, 'browser_click', { ref: ref('Rename'), dialog: 'accept' })).error).toContain('needs dialogText');
  const accept = call(mcp, 'browser_click', { ref: ref('Rename'), dialog: 'accept', dialogText: 'Luis' });
  const card = tab.locator('senda-approval');
  await expect(card.getByText('Luis')).toBeVisible();
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect(await accept).toMatchObject({ dialogs: [{ type: 'prompt', answer: 'accepted' }] });
  await expect(tab.locator('#out')).toHaveText('name: Luis');
  expect(await call(mcp, 'browser_click', { ref: ref('Later') })).not.toHaveProperty('dialogs');
  await expect(tab.locator('#out')).toHaveText('later no');
  expect(await call(mcp, 'browser_snapshot')).toMatchObject({ dialogs: [{ type: 'confirm', message: expect.stringContaining('Later?'), answer: 'cancelled' }] });
});

test('a dialog the guard cannot catch stops the click with PAGE_DIALOG instead of hanging', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  // Playwright dismisses dialogs nobody listens to; a listener that never answers keeps it open like a real browser.
  context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!.on('dialog', () => {});
  const start = Date.now();
  expect((await call(mcp, 'browser_click', { ref: ref('Kept native') })).error).toContain('PAGE_DIALOG');
  expect(Date.now() - start).toBeLessThan(15_000);
});
