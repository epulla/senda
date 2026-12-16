// @vitest-environment happy-dom
import { beforeAll, expect, it } from 'vitest';
import { installDialogGuard, restoreDialogs, takeDialogs } from '../src/injected/dialogs';

// Stands in for the real dialog, where the user clicks OK.
window.confirm = () => true;
const native = window.confirm;
beforeAll(() => installDialogGuard());

it('answers alert OK and cancels confirm and prompt, recording each once', () => {
  window.alert('Saved');
  expect(window.confirm('Drop Ana?')).toBe(false);
  expect(window.prompt('Your name?', 'Ana')).toBeNull();
  expect(takeDialogs()).toEqual([
    { type: 'alert', message: 'Saved', answer: 'ok' },
    { type: 'confirm', message: 'Drop Ana?', answer: 'cancelled' },
    { type: 'prompt', message: 'Your name?', answer: 'cancelled' },
  ]);
  expect(takeDialogs()).toEqual([]);
});

const acceptDialogs = (on: boolean) => dispatchEvent(new CustomEvent('senda:accept-dialogs', { detail: on }));

it('answers confirm OK only while accepting, and still cancels prompt', () => {
  acceptDialogs(true);
  expect(window.confirm('Fail run?')).toBe(true);
  expect(window.prompt('Why?')).toBeNull();
  acceptDialogs(false);
  expect(window.confirm('Again?')).toBe(false);
  expect(takeDialogs().map((r) => r.answer)).toEqual(['ok', 'cancelled', 'cancelled']);
});

it('opens the real confirm with user activation and records the user\'s answer', () => {
  Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true });
  expect(window.confirm('Fail run?')).toBe(true);
  delete (navigator as any).userActivation;
  expect(takeDialogs()).toEqual([{ type: 'confirm', message: 'Fail run?', answer: 'ok' }]);
});

it('keeps at most 20 records of 2000 characters', () => {
  for (let i = 0; i < 25; i++) window.confirm('x'.repeat(3000));
  const records = takeDialogs();
  expect(records).toHaveLength(20);
  expect(records[0]!.message).toHaveLength(2000);
});

it('gives the browser its dialogs back on restore and swaps them again on the next install', () => {
  const guarded = window.confirm;
  restoreDialogs();
  expect(window.confirm).toBe(native);
  installDialogGuard();
  expect(window.confirm).toBe(guarded);
});
