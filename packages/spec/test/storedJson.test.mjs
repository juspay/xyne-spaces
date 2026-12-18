import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { UnreadableString, isStoredPlaintext, mapUnreadableText, storedJsonListsOf, storedJsonRule, unreadableString } from '../dist/index.js';

const schema = z.object({
  actions: z.array(z.object({ id: z.string(), n: z.number(), label: unreadableString(), meta: z.object({ role: z.string(), note: unreadableString().optional() }) })).nullable(),
  settings: z.object({ theme: z.string() }),
});
const lists = storedJsonListsOf(schema);
const rule = storedJsonRule(lists.columns, lists.plaintextFields);
const upper = (column, value) => mapUnreadableText(rule, column, value, (text) => text.toUpperCase());

test('the lists come from the schema, as a request rule\'s does', () => {
  assert.deepEqual(lists, { columns: ['actions', 'settings'], plaintextFields: ['actions[].id', 'actions[].meta.role', 'actions[].n', 'settings'], problems: [] });
  assert.equal(storedJsonListsOf(z.object({ byId: z.record(z.string(), z.object({ name: unreadableString() })) })).problems.length, 1);
});

test('every text is sealed but the listed plaintext, at any depth', () => {
  assert.deepEqual(upper('actions', [{ id: 'a', n: 1, label: 'x', meta: { role: 'r', note: 'y' } }]), [{ id: 'a', n: 1, label: 'X', meta: { role: 'r', note: 'Y' } }]);
});

test('text the schema does not name is sealed too', () => {
  assert.deepEqual(upper('actions', [{ id: 'a', added: 'x', more: { deep: ['y', 2, null, true] } }, 'z']), [{ id: 'a', added: 'X', more: { deep: ['Y', 2, null, true] } }, 'Z']);
  assert.equal(upper('actions', 'bare'), 'BARE');
});

test('a plaintext column, and one the rule does not name, stay as they are', () => {
  const value = { theme: 'dark', other: 'x' };
  assert.equal(upper('settings', value), value);
  assert.equal(upper('unlisted', value), value);
});

test('the input is untouched, boxes are handed over, other objects are left alone', () => {
  const box = UnreadableString.make('s');
  const date = new Date();
  const value = [{ label: box, at: date }];
  const seen = [];
  const out = mapUnreadableText(rule, 'actions', value, (text) => (seen.push(text), 'new'));
  assert.deepEqual(seen, [box]);
  assert.equal(out[0].label, 'new');
  assert.equal(out[0].at, date);
  assert.equal(value[0].label, box);
  assert.equal(JSON.stringify(upper('actions', JSON.parse('[{"__proto__":{"x":"a"}}]'))), '[{"__proto__":{"x":"A"}}]');
});

test('a rule with a path that is not one, or in no listed column, is refused', () => {
  for (const bad of ['actions.*.id', 'other.id', '[].id', '']) assert.throws(() => storedJsonRule(['actions'], [bad]), /is not a path into/, bad);
});

test('isStoredPlaintext: only a listed path, or what is under one', () => {
  assert.equal(isStoredPlaintext(rule, 'actions', ['0', 'id']), true);
  assert.equal(isStoredPlaintext(rule, 'settings', ['theme']), true);
  for (const path of [[], ['0'], ['0', 'label'], ['0', 'meta'], ['0', 'added']]) assert.equal(isStoredPlaintext(rule, 'actions', path), false, path.join('.'));
});
