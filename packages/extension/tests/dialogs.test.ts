// @vitest-environment happy-dom
import { beforeAll, expect, it } from 'vitest';
import { armDialog, installDialogGuard, restoreDialogs, takeDialogs } from '../src/injected/dialogs';

const native = window.confirm;
beforeAll(() => expect(installDialogGuard('s')).toBe(true));

it('answers alert OK and cancels confirm and prompt, recording each once', () => {
  window.alert('Saved');
  expect(window.confirm('Drop Ana?')).toBe(false);
  expect(window.prompt('Your name?', 'Ana')).toBeNull();
  expect(takeDialogs('s')).toEqual([
    { type: 'alert', message: 'Saved', answer: 'ok' },
    { type: 'confirm', message: 'Drop Ana?', answer: 'cancelled' },
    { type: 'prompt', message: 'Your name?', answer: 'cancelled' },
  ]);
  expect(takeDialogs('s')).toEqual([]);
});

it('accepts only the armed type and message, once, with the approved answer', () => {
  armDialog('s', { type: 'confirm', message: 'Drop Ana?', text: null });
  expect(window.prompt('Drop Ana?')).toBeNull();
  armDialog('s', { type: 'confirm', message: 'Drop Ana?', text: null });
  expect(window.confirm('Drop Luis?')).toBe(false);
  armDialog('s', { type: 'confirm', message: 'Drop Ana?', text: null });
  expect(window.confirm('Drop Ana?')).toBe(true);
  expect(window.confirm('Drop Ana?')).toBe(false);
  armDialog('s', { type: 'prompt', message: 'Your name?', text: 'Luis' });
  expect(window.prompt('Your name?', 'Ana')).toBe('Luis');
  armDialog('s', { type: 'confirm', message: 'Drop Ana?', text: null });
  armDialog('s', null);
  expect(window.confirm('Drop Ana?')).toBe(false);
  expect(takeDialogs('s')!.map((d) => d.answer)).toEqual(['cancelled', 'cancelled', 'accepted', 'cancelled', 'accepted', 'cancelled']);
});

it('ignores calls without the secret and cannot be replaced by the page', () => {
  expect(armDialog('page', { type: 'confirm', message: 'Drop Ana?', text: null })).toBe(false);
  expect(window.confirm('Drop Ana?')).toBe(false);
  expect(takeDialogs('page')).toBeNull();
  const key = Symbol.for('senda.dialogs');
  expect(() => Object.defineProperty(window, key, { value: {} })).toThrow();
  expect(Object.isFrozen((window as any)[key])).toBe(true);
  takeDialogs('s');
});

it('installs once per secret and gives the browser its dialogs back on restore', () => {
  const guarded = window.confirm;
  expect(installDialogGuard('s')).toBe(true);
  expect(window.confirm).toBe(guarded);
  restoreDialogs('s');
  expect(window.confirm).toBe(native);
});
