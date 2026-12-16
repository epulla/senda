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

test('a click that opens confirm returns at once with it cancelled, while the user\'s own click still gets the real dialog', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  const tab = context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!;
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana') })).toMatchObject({
    dialogs: [{ type: 'confirm', message: expect.stringContaining('Drop Ana?'), answer: 'cancelled' }],
  });
  await expect(tab.locator('#out')).toHaveText('kept');
  const shown = new Promise<string>((resolve) => tab.once('dialog', (dialog) => (resolve(dialog.message()), void dialog.accept())));
  await tab.getByRole('button', { name: 'Drop Ana' }).click();
  expect(await shown).toBe('Drop Ana?');
  await expect(tab.locator('#out')).toHaveText('dropped');
});

// Playwright's own page checks count as user activation, so this test reads the page through Senda only.
test('alert is answered OK, prompt is cancelled, and a later confirm shows up on the next command', async ({ mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  expect(await call(mcp, 'browser_click', { ref: ref('Note') })).toMatchObject({ dialogs: [{ type: 'alert', message: expect.stringContaining('Noted'), answer: 'ok' }] });
  expect(await call(mcp, 'browser_click', { ref: ref('Rename') })).toMatchObject({ dialogs: [{ type: 'prompt', answer: 'cancelled' }] });
  expect((await call(mcp, 'browser_snapshot')).snapshot).toContain('p: name: null');
  expect(await call(mcp, 'browser_click', { ref: ref('Later') })).not.toHaveProperty('dialogs');
  await new Promise((resolve) => setTimeout(resolve, 600));
  const later = await call(mcp, 'browser_snapshot');
  expect(later).toMatchObject({ dialogs: [{ type: 'confirm', message: expect.stringContaining('Later?'), answer: 'cancelled' }] });
  expect(later.snapshot).toContain('p: later no');
});

test('a dialog the guard cannot catch stops the click with PAGE_DIALOG, and the result is checked after the user answers', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  // Playwright dismisses dialogs nobody listens to; holding it keeps it open like a real browser until the "user" answers.
  const tab = context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!;
  const held = new Promise<import('@playwright/test').Dialog>((resolve) => tab.once('dialog', resolve));
  const start = Date.now();
  const blocked = (await call(mcp, 'browser_click', { ref: ref('Kept native') })).error;
  expect(blocked).toContain('PAGE_DIALOG');
  expect(blocked).toContain('may already have happened');
  expect(Date.now() - start).toBeLessThan(15_000);
  await (await held).accept();
  expect((await call(mcp, 'browser_snapshot')).snapshot).toContain('p: kept yes');
});

test('dialog: "accept" answers confirm OK by itself under Never ask, and plain clicks still cancel', async ({ context, mcp, fixtureUrl }) => {
  await context.serviceWorkers()[0]!.evaluate(() =>
    (globalThis as any).chrome.storage.local.set({ settings: { askBefore: 'never', allowedDomains: [], blockedDomains: [], alwaysSites: [] } }),
  );
  let ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana') })).toMatchObject({ dialogs: [{ type: 'confirm', answer: 'cancelled' }] });
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana'), dialog: 'accept' })).toMatchObject({
    dialogs: [{ type: 'confirm', message: expect.stringContaining('Drop Ana?'), answer: 'ok' }],
  });
  expect(await call(mcp, 'browser_click', { ref: ref('Rename'), dialog: 'accept' })).toMatchObject({ dialogs: [{ type: 'prompt', answer: 'cancelled' }] });
  expect(await call(mcp, 'browser_click', { ref: ref('Drop Ana') })).toMatchObject({ dialogs: [{ type: 'confirm', answer: 'cancelled' }] });
  await call(mcp, 'browser_click', { ref: ref('Fail run'), dialog: 'accept' });
  const tab = context.pages().find((page) => page.url().includes('/site/dialogs.html'))!;
  await expect(tab).toHaveURL(/sent=1/);
  ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  const press = await call(mcp, 'browser_press_key', { key: 'Enter', ref: ref('Drop Ana'), dialog: 'accept' });
  expect(press).toMatchObject({ dialogs: [{ type: 'confirm', answer: 'ok' }] });
});

test('dialog: "accept" otherwise shows the card, and the user\'s Allow lets them answer the real confirm', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  const tab = context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!;
  const click = call(mcp, 'browser_click', { ref: ref('Fail run'), dialog: 'accept' });
  const card = tab.locator('senda-approval');
  await expect(card.getByText('click OK in the browser’s dialog')).toBeVisible();
  const shown = new Promise<string>((resolve) => tab.once('dialog', (dialog) => (resolve(dialog.message()), void dialog.accept())));
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  expect(await shown).toBe('Are you sure?');
  expect(await click).not.toHaveProperty('error');
  await expect(tab).toHaveURL(/sent=1/);
});
