import { expect, it } from 'vitest';
import { outdatedSide } from '../src/core/version';

it.each([
  ['0.2.0', '0.3.0', 'server'],
  ['0.4.0', '0.3.0', 'extension'],
  ['0.3.0', '0.3.0', undefined],
  ['', '0.3.0', undefined],
])('server %s vs extension %s → %s', (server, extension, expected) => {
  expect(outdatedSide(server, extension)).toBe(expected);
});
