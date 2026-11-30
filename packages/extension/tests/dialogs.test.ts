// @vitest-environment happy-dom
import { beforeAll, expect, it, vi } from 'vitest';
import { armDialog, installDialogGuard, takeDialogs } from '../src/injected/dialogs';

beforeAll(() => installDialogGuard());

it('answers alert OK and cancels confirm and prompt, recording each once', () => {
  window.alert('Saved');
  expect(window.confirm('Delete Ana?')).toBe(false);
  expect(window.prompt('Your name?', 'Ana')).toBeNull();
  expect(takeDialogs()).toEqual([
    { type: 'alert', message: 'Saved', answer: 'ok' },
    { type: 'confirm', message: 'Delete Ana?', answer: 'cancelled' },
    { type: 'prompt', message: 'Your name?', answer: 'cancelled' },
  ]);
  expect(takeDialogs()).toEqual([]);
});

it('accepts only the armed message, once, and not after it expires', () => {
  armDialog('Delete Ana?');
  expect(window.confirm('Delete Luis?')).toBe(false);
  expect(window.confirm('Delete Ana?')).toBe(true);
  expect(window.confirm('Delete Ana?')).toBe(false);
  armDialog('Your name?', 'Luis');
  expect(window.prompt('Your name?', 'Ana')).toBe('Luis');
  vi.useFakeTimers();
  armDialog('Delete Ana?');
  vi.advanceTimersByTime(10_001);
  expect(window.confirm('Delete Ana?')).toBe(false);
  vi.useRealTimers();
  armDialog('Delete Ana?');
  armDialog(null);
  expect(window.confirm('Delete Ana?')).toBe(false);
  expect(takeDialogs().map((d) => d.answer)).toEqual(['cancelled', 'accepted', 'cancelled', 'accepted', 'cancelled', 'cancelled']);
});

it('installs once per page', () => {
  const confirm = window.confirm;
  installDialogGuard();
  expect(window.confirm).toBe(confirm);
});
