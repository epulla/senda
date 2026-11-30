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

test('a dialog the guard cannot catch stops the click with PAGE_DIALOG instead of hanging', async ({ context, mcp, fixtureUrl }) => {
  const ref = await open(mcp, `${fixtureUrl}/site/dialogs.html`);
  // Playwright dismisses dialogs nobody listens to; a listener that never answers keeps it open like a real browser.
  context.pages().find((page) => page.url().endsWith('/site/dialogs.html'))!.on('dialog', () => {});
  const start = Date.now();
  expect((await call(mcp, 'browser_click', { ref: ref('Kept native') })).error).toContain('PAGE_DIALOG');
  expect(Date.now() - start).toBeLessThan(15_000);
});
