import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures';

test('popup and side panel show which side is out of date', async ({ context, extensionId, mcp }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  await expect(popup.getByText(`Senda app v${version}`, { exact: true })).toBeVisible();
  await expect(popup.getByText('Senda update available')).toHaveCount(0);
  await expect(popup.getByText('Chrome will update Senda soon.')).toHaveCount(0);

  // As if an older Senda app answered.
  await popup.evaluate(() => (globalThis as any).chrome.storage.session.set({ serverVersion: '0.1.0' }));
  await expect(popup.getByText('Senda update available: download the new server, then restart your AI app.')).toBeVisible();
  await expect(popup.getByRole('link', { name: 'Download (Patio, Claude Code, Cursor…)' })).toHaveAttribute('href', 'https://github.com/epulla/senda/releases/latest');
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.getByText('Senda update available')).toBeVisible();

  // As if a newer Senda app answered.
  await popup.evaluate(() => (globalThis as any).chrome.storage.session.set({ serverVersion: '99.0.0' }));
  await expect(popup.getByText('Chrome will update Senda soon.')).toBeVisible();
  await expect(panel.getByText('Chrome will update Senda soon.')).toBeVisible();
});
