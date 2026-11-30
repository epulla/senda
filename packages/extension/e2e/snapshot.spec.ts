import { test, expect } from './fixtures';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const read = async (mcp: Client, args: Record<string, unknown> = {}) => {
  const result = await mcp.callTool({ name: 'browser_snapshot', arguments: args });
  const [first] = result.content as { text: string }[];
  return result.isError ? `ERROR ${first?.text}` : String(JSON.parse(first?.text ?? '{}').snapshot);
};
const open = async (mcp: Client, url: string, until: string) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url } });
  let text = '';
  await expect.poll(async () => (text = await read(mcp)).includes(until)).toBe(true);
  return text;
};

test('snapshot lists table rows, plain div text once and same-origin iframes', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/snapshot.html`, 'Frame Ingeniería');
  expect(text).toContain('row: Número | Estudiante | Estado\nrow: SOL-001 | Ana Ruiz | Pendiente\nrow: SOL-002 | Luis Mora | Pendiente');
  expect(text.match(/Card Alpha/g)).toHaveLength(1);
  expect(text).toContain('div: Card Alpha');
  expect(text).toContain('div: owner: Ana');
  expect(text).toContain(`[iframe ${new URL(fixtureUrl).origin}]\n  [16] table:\n  row: Campo | Valor\n  row: Carrera | Frame Ingeniería`);
});

test('snapshot prints input values without doubled quotes', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/snapshot.html`, 'Buscar modulo');
  expect(text).not.toContain('""""');
  expect(text).toMatch(/\[\d+\] input "Buscar modulo"\n/);
  expect(text).toMatch(/\[\d+\] input "Filtro" value="abc"\n/);
  expect(text).toMatch(/\[\d+\] input "Clave" \(hidden\)/);
});

test('snapshot names icon-only buttons and links', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/snapshot.html`, 'Labelled');
  for (const line of ['a "Ver"', 'button "Gestionar"', 'button "icon:pencil"', 'a "href:/pro_especies?acc=1"', 'button "Labelled"', 'button "Borrar"'])
    expect(text).toMatch(new RegExp(`\\[\\d+\\] ${line.replace(/[?]/g, '\\$&')}`));
  expect(text).not.toMatch(/\] (button|a) ""/);
});

test('snapshot with ref reads only that element and rejects stale refs', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/snapshot.html`, 'SOL-002');
  const ref = text.match(/\[(\d+)\] table:/)![1];
  const scoped = await read(mcp, { ref });
  expect(scoped).toContain(`[${ref}] table:\nrow: Número | Estudiante | Estado`);
  expect(scoped).toContain('SOL-002');
  expect(scoped).not.toContain('Solicitudes Asignadas');
  expect(scoped).not.toContain('Card Alpha');
  expect(await read(mcp, { ref: '9999' })).toMatch(/REF_NOT_FOUND.*take a new snapshot/);
});

test('snapshot names SGA-style icon-font and dropdown buttons and skips unnamed containers', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/sga.html`, '10001');
  expect(text).toMatch(/\[\d+\] a "icon:half-moon"/);
  expect(text).toMatch(/\[\d+\] button "icon:calendar-1" \(menu: Agenda\)/);
  expect(text).toMatch(/row: 10001 \| \[\d+\] button "icon:more" \(menu: Ingresar Gestión\)/);
  expect(text).not.toMatch(/\] (button|a) ""/);
  expect(text).not.toMatch(/^\[\d+\] (div|ul|ol)$/m);
});

test('snapshot keeps display: contents text, combobox children and button cells', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/snapshot.html`, 'Row Ana');
  expect(text).toContain('p: Contents form text');
  expect(text).toMatch(/\[\d+\] combobox "City"\n\[\d+\] input "City search"\n\[\d+\] button "Open city"/);
  expect(text).toMatch(/row: \[\d+\] button "Edit row" \| Row Ana/);
});

test('snapshot right after navigate waits for rows filled in after load', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/late.html` } });
  expect(await read(mcp)).toContain('row: 2 | Late Luis');
});

test('snapshot right after a slow load waits for the table its load handler fetches', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/ajax.html` } });
  expect(await read(mcp)).toContain('row: 2 | Ajax Luis');
});

test('snapshot right after navigate gives refs that still work after an SPA replaces its first render', async ({ context, mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/spa-login.html` } });
  const text = await read(mcp);
  const page = context.pages().find((p) => p.url().endsWith('/site/spa-login.html'))!;
  await page.waitForFunction(() => (window as any).swapped);
  const ref = text.match(/\[(\d+)\] input "Email"/)![1];
  const result = await mcp.callTool({ name: 'browser_type', arguments: { ref, text: 'ana@example.test' } });
  expect(result.isError ? (result.content as { text: string }[])[0]?.text : '').toBe('');
  expect(await page.inputValue('input[type=email]')).toBe('ana@example.test');
  await page.evaluate('render()');
  const password = text.match(/\[(\d+)\] input "Password"/)![1];
  const retyped = await mcp.callTool({ name: 'browser_type', arguments: { ref: password, text: 'pw' } });
  expect(JSON.parse((retyped.content as { text: string }[])[0]!.text)).toMatchObject({ reResolved: true });
  expect(await page.inputValue('input[type=password]')).toBe('pw');
});

test('snapshot right after a click waits for an SPA route change that first empties the page', async ({ context, mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/spa-route.html`, 'Sign in');
  const page = context.pages().find((p) => p.url().endsWith('/site/spa-route.html'))!;
  await page.waitForFunction(() => performance.now() - performance.getEntriesByType('navigation')[0]!.toJSON().loadEventEnd > 5000);
  const ref = text.match(/\[(\d+)\] button "Sign in"/)![1];
  await mcp.callTool({ name: 'browser_click', arguments: { ref } });
  expect(await read(mcp)).toContain('Dashboard');
});

test('snapshot right after a click waits while the clicked button shows it is busy', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/spa-busy.html`, 'Sign in');
  const ref = text.match(/\[(\d+)\] button "Sign in"/)![1];
  await mcp.callTool({ name: 'browser_click', arguments: { ref } });
  expect(await read(mcp)).toContain('Dashboard');
});

test('snapshot right after a click that loads a new page while the button is busy returns the new page', async ({ mcp, fixtureUrl }) => {
  const text = await open(mcp, `${fixtureUrl}/site/busy-reload.html`, 'Sign in');
  const ref = text.match(/\[(\d+)\] button "Sign in"/)![1];
  await mcp.callTool({ name: 'browser_click', arguments: { ref } });
  const start = Date.now();
  expect(await read(mcp)).toContain('row: 2 | Late Luis');
  expect(Date.now() - start).toBeLessThan(5000);
});

test('snapshot of a page that never stops changing returns within 3 s after load, then within about a second', async ({ context, mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/ticker.html` } });
  let start = Date.now();
  expect(await read(mcp)).toContain('Ticks:');
  expect(Date.now() - start).toBeLessThan(3300);
  await context.pages().find((p) => p.url().endsWith('/site/ticker.html'))!.waitForTimeout(2000);
  start = Date.now();
  expect(await read(mcp)).toContain('Ticks:');
  expect(Date.now() - start).toBeLessThan(1200);
});

test('snapshot waits while an already-loaded page changes only attributes', async ({ context, mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/reveal.html` } });
  const page = context.pages().find((p) => p.url().endsWith('/site/reveal.html'))!;
  await page.waitForTimeout(1100);
  await page.evaluate(() => (window as any).startReveal());
  expect(await read(mcp)).toContain('row: 1 | Shown Ana');
});

test('snapshot reads an app that mounts into 0-height wrappers, like WhatsApp Web', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/zero-mount.html` } });
  const text = await read(mcp);
  expect(text).toContain('h1: Chats');
  expect(text).toMatch(/\[\d+\] input "Search or start a new chat"\n\[\d+\] button "New chat"/);
  expect(text).not.toMatch(/Hidden secret|Skipped secret|Clear secret/);
});

test('snapshot of a page with visible text it cannot reach suggests a screenshot', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/unreadable.html` } });
  const result = await mcp.callTool({ name: 'browser_snapshot', arguments: {} });
  expect(JSON.parse((result.content as { text: string }[])[0]!.text).note).toContain('use browser_screenshot');
});

test('snapshot hides the content of a closed details until its summary opens it', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/details.html` } });
  const closed = await read(mcp);
  expect(closed).toMatch(/\[\d+\] summary "Archived" \(closed\)/);
  expect(closed).not.toMatch(/Archived secret|Loose secret|Secret link|Wrapped secret|Extra secret|Caption secret/);
  expect(closed).toMatch(/table: Grades \[\d+\] summary "Notes" \(closed\)/);
  const ref = closed.match(/\[(\d+)\] summary "Archived"/)![1];
  await mcp.callTool({ name: 'browser_click', arguments: { ref } });
  expect(await read(mcp)).toMatch(/summary "Archived" \(open\)[\s\S]*Archived secret[\s\S]*Secret link[\s\S]*Wrapped secret/);
});

test('snapshot leaves out a closed modal that is only hidden by visibility, and Escape closes it once open', async ({ mcp, fixtureUrl }) => {
  await mcp.callTool({ name: 'browser_navigate', arguments: { url: `${fixtureUrl}/site/hidden-modal.html` } });
  const closed = await read(mcp);
  expect(closed).not.toContain('Send WhatsApp template');
  expect(closed).toMatch(/\[\d+\] button "Still shown"/);
  expect(closed).not.toMatch(/Hidden wrapper text|Hidden button|Contents hidden text/);
  expect(closed).toMatch(/\[\d+\] button "Contents shown"/);
  const ref = closed.match(/\[(\d+)\] button "Open template"/)![1];
  await mcp.callTool({ name: 'browser_click', arguments: { ref } });
  expect(await read(mcp)).toContain('h3: Send WhatsApp template');
  await mcp.callTool({ name: 'browser_press_key', arguments: { key: 'Escape' } });
  expect(await read(mcp)).not.toContain('Send WhatsApp template');
});
