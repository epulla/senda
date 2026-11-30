// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { attachFiles, dropUpload, probeFileInput, probeKeyTarget, receiveChunk } from '../src/injected/actions';
import { snapshotPage } from '../src/injected/snapshot';

it.each([
  ['the input itself', '<input type="file" id="f" data-senda-ref="1">', { multiple: false }],
  ['a label for it', '<label for="f" data-senda-ref="1">Upload</label><input type="file" id="f" multiple>', { multiple: true }],
  ['a label around it', '<label data-senda-ref="1">Upload <input type="file" id="f"></label>', { multiple: false }],
  ['aria-controls', '<button aria-controls="f" data-senda-ref="1">Pick</button><div><input type="file" id="f"></div>', { multiple: false }],
  ['the one in its form', '<form><div><button data-senda-ref="1">Attach</button></div><input type="file" id="f" hidden></form>', { multiple: false }],
  ['two in its form', '<form><button data-senda-ref="1">Attach</button><input type="file"><input type="file"></form>', { error: 'ambiguous' }],
  ['none in its form', '<form><button data-senda-ref="1">Attach</button></form><input type="file">', { error: 'none' }],
  ['a disabled one', '<input type="file" id="f" disabled data-senda-ref="1">', { error: 'disabled' }],
  ['an unrelated button', '<div><button data-senda-ref="1">Other</button></div><input type="file">', { error: 'none' }],
])('resolves %s', (_, html, expected) => {
  document.body.innerHTML = html;
  expect(probeFileInput('1', 't')).toEqual(expected);
  if ('multiple' in expected) expect((globalThis as any).__sendaUploads.t.input.id).toBe('f');
});

it('snapshot gives hidden file inputs a ref', () => {
  document.body.innerHTML = '<button>Attach</button><input type="file" aria-label="Timesheet" style="display:none">';
  Element.prototype.getBoundingClientRect = function () {
    return { width: (this as HTMLElement).style.display === 'none' ? 0 : 10, height: 10 } as DOMRect;
  };
  expect(snapshotPage()).toBe('[1] button "Attach"\n[2] input "Timesheet" (file, hidden)');
});

const pick = (token: string, data: string) => {
  expect(receiveChunk(token, self.origin, 0, btoa(data))).toBe(true);
  return attachFiles(token, self.origin, [{ name: `${token}.txt`, type: 'text/plain', lastModified: 1 }]);
};

it('puts received bytes into the picked field and fires change; another site gets nothing', async () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1">';
  const input = document.querySelector('input')!;
  const changed = vi.fn();
  input.addEventListener('change', changed);
  probeFileInput('1', 't');
  expect(receiveChunk('t', 'https://other.test', 0, btoa('hi'))).toBe(false);
  expect(pick('t', 'hi')).toEqual({ accepted: ['t.txt'] });
  expect(await input.files![0]!.text()).toBe('hi');
  expect(changed).toHaveBeenCalledOnce();
});

it('keeps overlapping uploads to their own fields and never follows a replaced field', async () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1"><input type="file" data-senda-ref="2">';
  const [a, b] = document.querySelectorAll('input');
  probeFileInput('1', 'a');
  probeFileInput('2', 'b');
  expect(pick('b', 'bee')).toEqual({ accepted: ['b.txt'] });
  expect(pick('a', 'ay')).toEqual({ accepted: ['a.txt'] });
  expect([await a!.files![0]!.text(), await b!.files![0]!.text()]).toEqual(['ay', 'bee']);
  probeFileInput('1', 'c');
  a!.replaceWith(Object.assign(document.createElement('input'), { type: 'file' }));
  expect(pick('c', 'x')).toEqual({ error: 'missing' });
});

it('stages pieces as Blobs and drops a pending upload with its bytes', () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1">';
  probeFileInput('1', 'd');
  receiveChunk('d', self.origin, 0, btoa('x'));
  // Staged as Blobs, so the decoded bytes of earlier pieces aren't kept in page memory.
  expect((globalThis as any).__sendaUploads.d.parts[0][0]).toBeInstanceOf(Blob);
  dropUpload('d');
  expect(receiveChunk('d', self.origin, 0, btoa('x'))).toBe(false);
  expect((globalThis as any).__sendaUploads.d).toBeUndefined();
});

it('refuses a ref from an older snapshot numbering before touching the page', () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1"><button data-senda-ref="2">Focus me</button>';
  expect(probeFileInput('1', 's', 'older')).toEqual({ error: 'stale' });
  expect((globalThis as any).__sendaUploads?.s).toBeUndefined();
  expect(probeKeyTarget('m', '2', 'older')).toMatchObject({ stale: true });
  expect(document.activeElement).not.toBe(document.querySelector('button'));
});

it('a visible label for a hidden upload field gets a ref that browser_upload resolves', () => {
  document.body.innerHTML = '<label for="f">Attach timesheet</label><input type="file" id="f" style="display:none">';
  Element.prototype.getBoundingClientRect = function () {
    return { width: (this as HTMLElement).style.display === 'none' ? 0 : 10, height: 10 } as DOMRect;
  };
  const text = snapshotPage()!;
  const ref = text.match(/\[(\d+)\] label/)![1]!;
  expect(probeFileInput(ref, 'l')).toEqual({ multiple: false });
  expect((globalThis as any).__sendaUploads.l.input.id).toBe('f');
});

it('refuses to attach after the time the background stopped waiting', () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1">';
  probeFileInput('1', 'late');
  receiveChunk('late', self.origin, 0, btoa('x'));
  expect(attachFiles('late', self.origin, [{ name: 'x.txt', type: 'text/plain', lastModified: 1 }], Date.now() - 1)).toEqual({ error: 'late' });
  expect(document.querySelector('input')!.files?.length ?? 0).toBe(0);
});

it('checks the cutoff right before the field changes, after the files are built', () => {
  document.body.innerHTML = '<input type="file" data-senda-ref="1">';
  probeFileInput('1', 'edge');
  receiveChunk('edge', self.origin, 0, btoa('x'));
  const commitBy = Date.now() + 1000;
  let built = false;
  const add = DataTransferItemList.prototype.add;
  vi.spyOn(DataTransferItemList.prototype, 'add').mockImplementation(function (this: DataTransferItemList, ...args: any[]) {
    built = true;
    return (add as any).apply(this, args);
  });
  vi.spyOn(Date, 'now').mockImplementation(() => (built ? commitBy + 1 : commitBy - 1));
  expect(attachFiles('edge', self.origin, [{ name: 'x.txt', type: 'text/plain', lastModified: 1 }], commitBy)).toEqual({ error: 'late' });
  expect(document.querySelector('input')!.files?.length ?? 0).toBe(0);
  vi.restoreAllMocks();
});
