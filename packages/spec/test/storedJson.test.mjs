import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { UnreadableString, declaredStoredPaths, isStoredPath, mapStoredPaths, storedPaths, unreadableString } from '../dist/index.js';

const schema = z.object({
  actions: z.array(z.object({ id: z.string(), n: z.number(), label: unreadableString(), meta: z.object({ role: z.string(), note: unreadableString().optional() }) })).nullable(),
  tags: z.array(unreadableString()),
  settings: z.object({ theme: z.string() }),
});

test('a schema declares the paths of its unreadableString() leaves', () => {
  assert.deepEqual(declaredStoredPaths(schema), { paths: ['actions[].label', 'actions[].meta.note', 'tags[]'], problems: [] });
  assert.equal(declaredStoredPaths(z.object({ byId: z.record(z.string(), z.object({ name: unreadableString() })) })).problems.length, 1);
});

test('a field is a path when it has a . or a [', () => {
  assert.deepEqual(['title', 'actions[].label', 'config.a', 'tags[]'].map(isStoredPath), [false, true, true, true]);
});

test('paths are grouped by column, each once; one that is not a path is refused', () => {
  const paths = storedPaths(['actions[].label', 'tags[]', 'actions[].meta.note', 'tags[]']);
  assert.deepEqual([...paths.keys()], ['actions', 'tags']);
  assert.deepEqual(paths.get('actions'), [['actions', '[]', 'label'], ['actions', '[]', 'meta', 'note']]);
  for (const bad of ['actions.*.id', '[].id', 'a..b']) assert.throws(() => storedPaths([bad]), /is not a path/, bad);
});

const paths = storedPaths(['actions[].label', 'actions[].meta.note', 'tags[]']);
const upper = (column, value) => mapStoredPaths(paths, column, value, (leaf) => (typeof leaf === 'string' ? leaf.toUpperCase() : leaf));

test('only what is at the paths is touched, every element at []', () => {
  const actions = [{ id: 'a', n: 1, label: 'x', other: 'keep', meta: { role: 'r', note: 'y' } }, { id: 'b', label: null }];
  assert.deepEqual(upper('actions', actions), [{ id: 'a', n: 1, label: 'X', other: 'keep', meta: { role: 'r', note: 'Y' } }, { id: 'b', label: null }]);
  assert.deepEqual(upper('tags', ['p', 'q']), ['P', 'Q']);
});

test('a column with no path, or a value without the path, stays as it is; the input is untouched', () => {
  const settings = { theme: 'dark' };
  assert.equal(upper('settings', settings), settings);
  assert.deepEqual(upper('actions', { not: 'an array' }), { not: 'an array' });
  const value = [{ label: 'x' }];
  upper('actions', value);
  assert.equal(value[0].label, 'x');
});

test('boxes at the paths are handed over as they are', () => {
  const box = UnreadableString.make('s');
  const seen = [];
  mapStoredPaths(paths, 'actions', [{ label: box }], (leaf) => (seen.push(leaf), leaf));
  assert.deepEqual(seen, [box]);
});
