import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { UnreadableString, declaredStoredPaths, isStoredPath, mapStoredPaths, mapUnreadableTextByKey, storedPaths, unreadableString } from '../dist/index.js';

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

test('by key name: text under a listed key stays, at any depth; the rest is sealed', async () => {
  const byKey = { plainKeys: new Set(['type', 'status']), plainKeyEndings: ['Id'], sealedUnder: new Set(['body']) };
  const input = {
    type: 'GET_TICKET',
    output: { ticketId: 't1', Id: 'x', status: 'OPEN', title: 'hello', tags: ['a'], status2: ['b'], n: 1, ok: true, none: null },
    steps: { g: { output: { type: 'T', note: 'n' } } },
    body: { status: 'angry', ticketId: 't2', deep: [{ type: 'x' }] },
  };
  const out = mapUnreadableTextByKey(byKey, input, (text) => text.toUpperCase());
  assert.deepEqual(out, {
    type: 'GET_TICKET',
    output: { ticketId: 't1', Id: 'X', status: 'OPEN', title: 'HELLO', tags: ['A'], status2: ['B'], n: 1, ok: true, none: null },
    steps: { g: { output: { type: 'T', note: 'N' } } },
    body: { status: 'ANGRY', ticketId: 'T2', deep: [{ type: 'X' }] },
  });
  assert.equal(mapUnreadableTextByKey(byKey, 'bare', (text) => text.toUpperCase()), 'BARE');
  const same = { type: 'A', n: 1 };
  assert.equal(mapUnreadableTextByKey(byKey, same, (text) => text.toUpperCase()), same);
  assert.deepEqual(Object.keys(out.output), Object.keys(input.output));
});

test('by key name: a key that is plaintext in one place only', async () => {
  const rule = {
    plainKeys: new Set(['type', 'label']),
    plainKeyEndings: [],
    sealedUnder: new Set(['body']),
    plainKeysUnder: new Map([
      ['form.fields', new Set(['name'])],
      ['form.fields.options', new Set(['value'])],
    ]),
  };
  const form = { fields: [{ type: 'select', name: 'choice', label: 'Pick', options: [{ label: 'Rides', value: 'rides', note: 'n' }] }, { type: 'text', name: 'message' }] };
  const input = {
    pauseState: { prompt: ['hi'], form },
    // The same keys anywhere else are content.
    name: 'someone',
    value: 'said',
    fields: [{ name: 'free', options: [{ value: 'v' }] }],
    options: [{ value: 'w' }],
    resumeData: { data: { choice: 'rides', message: 'help' } },
    // A payload from outside is sealed whatever its shape.
    body: { form },
  };
  const upper = (text) => text.toUpperCase();
  const sealedForm = { fields: [{ type: 'SELECT', name: 'CHOICE', label: 'PICK', options: [{ label: 'RIDES', value: 'RIDES', note: 'N' }] }, { type: 'TEXT', name: 'MESSAGE' }] };
  assert.deepEqual(mapUnreadableTextByKey(rule, input, upper), {
    pauseState: { prompt: ['HI'], form: { fields: [{ type: 'select', name: 'choice', label: 'Pick', options: [{ label: 'Rides', value: 'rides', note: 'N' }] }, { type: 'text', name: 'message' }] } },
    name: 'SOMEONE',
    value: 'SAID',
    fields: [{ name: 'FREE', options: [{ value: 'V' }] }],
    options: [{ value: 'W' }],
    resumeData: { data: { choice: 'RIDES', message: 'HELP' } },
    body: { form: sealedForm },
  });
  // Only a text is left: an object under the key is walked as anywhere else.
  assert.deepEqual(mapUnreadableTextByKey(rule, { form: { fields: [{ name: { first: 'a' } }] } }, upper), { form: { fields: [{ name: { first: 'A' } }] } });
  // Without the scoped list, the rule is what it was.
  const { plainKeysUnder: _dropped, ...plain } = rule;
  assert.deepEqual(mapUnreadableTextByKey(plain, { form: { fields: [{ name: 'choice' }] } }, upper), { form: { fields: [{ name: 'CHOICE' }] } });
});
