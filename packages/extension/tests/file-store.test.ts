import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { fileStore } from '../src/bg/state';

it('adds, lists, removes and purges picked files after 24 h', async () => {
  await fileStore.add([new File(['hello'], 'a.txt', { type: 'text/plain' }), new File(['xy'], 'b.csv')]);
  const [a, b] = (await fileStore.list()).sort((x, y) => x.name.localeCompare(y.name));
  expect([a!.name, a!.size, a!.type, b!.name, b!.size]).toEqual(['a.txt', 5, 'text/plain', 'b.csv', 2]);
  expect(await a!.blob.text()).toBe('hello');
  await fileStore.remove([a!.id]);
  expect((await fileStore.list()).map((f) => f.name)).toEqual(['b.csv']);
  await fileStore.purge(b!.addedAt + 24 * 60 * 60 * 1000 - 1);
  expect(await fileStore.list()).toHaveLength(1);
  await fileStore.purge(b!.addedAt + 24 * 60 * 60 * 1000);
  expect(await fileStore.list()).toEqual([]);
});
