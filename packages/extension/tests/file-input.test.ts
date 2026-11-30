// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { attachFiles, probeFileInput, receiveChunk } from '../src/injected/actions';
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
])('resolves %s', (_, html, expected) => {
  document.body.innerHTML = html;
  expect(probeFileInput('1', 't')).toEqual(expected);
  if ('multiple' in expected) expect(document.querySelector('[data-senda-upload="t"]')?.id).toBe('f');
});

it('snapshot gives hidden file inputs a ref', () => {
  document.body.innerHTML = '<button>Attach</button><input type="file" aria-label="Timesheet" style="display:none">';
  Element.prototype.getBoundingClientRect = function () {
    return { width: (this as HTMLElement).style.display === 'none' ? 0 : 10, height: 10 } as DOMRect;
  };
  expect(snapshotPage()).toBe('[1] button "Attach"\n[2] input "Timesheet" (file, hidden)');
});

it('puts received bytes into the marked field and fires change; another site gets nothing', async () => {
  document.body.innerHTML = '<input type="file" multiple data-senda-upload="t">';
  const input = document.querySelector('input')!;
  const changed = vi.fn();
  input.addEventListener('change', changed);
  expect(receiveChunk('t', 'https://other.test', 0, btoa('hi'))).toBe(false);
  expect(receiveChunk('t', self.origin, 0, btoa('hi'))).toBe(true);
  expect(attachFiles('t', self.origin, [{ name: 'a.txt', type: 'text/plain', lastModified: 1 }])).toEqual({ accepted: ['a.txt'] });
  expect(await input.files![0]!.text()).toBe('hi');
  expect(changed).toHaveBeenCalledOnce();
});
