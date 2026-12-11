import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

// Imports the BUILT output on purpose, like the other tests here.
import {
  UnreadableString,
  openForClient,
  makeUnreadable,
  mutatorContracts,
  UnreadableStringMisuse,
  redactUnreadable,
} from '../dist/index.js';

test('an UnreadableString shows nothing through any way of printing it', () => {
  const s = UnreadableString.make('hunter2');
  // Used as text it throws, so a mistake fails loudly instead of sending "<redacted>" somewhere.
  assert.throws(() => String(s), UnreadableStringMisuse);
  assert.throws(() => `${s}`, UnreadableStringMisuse);
  assert.throws(() => s + '', UnreadableStringMisuse);
  assert.throws(() => JSON.stringify({ s }), UnreadableStringMisuse);
  // Debug printing and the logger's redaction still show nothing.
  assert.deepEqual(redactUnreadable({ s }), { s: '<redacted>' });
  assert.equal(inspect(s), 'UnreadableString(<redacted>)');
  assert.equal(inspect({ nested: { s } }), '{ nested: { s: UnreadableString(<redacted>) } }');
  assert.deepEqual(Object.keys(s), []);
  assert.deepEqual({ ...s }, {});
  assert.ok(!JSON.stringify(structuredClone({ ...s })).includes('hunter2'));
});

test('a door returns the value and rejects anything that is not an UnreadableString', () => {
  assert.equal(openForClient(UnreadableString.make('hunter2')), 'hunter2');
  assert.throws(() => openForClient('hunter2'), TypeError);
  assert.throws(() => openForClient({ toString: () => '<redacted>' }), TypeError);
});

test('contracts list their unreadable fields, through .optional() too', () => {
  assert.deepEqual(mutatorContracts['conversations.send'].unreadableFields, ['content']);
  assert.deepEqual(mutatorContracts['messages.update'].unreadableFields, ['content']);
});

test('makeUnreadable wraps only the unreadable fields and leaves the input untouched', () => {
  const body = { messageId: 'm1', content: 'hello' };
  const wrapped = makeUnreadable(mutatorContracts['messages.update'], body);
  assert.ok(wrapped.content instanceof UnreadableString);
  assert.equal(openForClient(wrapped.content), 'hello');
  assert.equal(wrapped.messageId, 'm1');
  assert.equal(body.content, 'hello');
  assert.throws(() => JSON.stringify(wrapped), UnreadableStringMisuse);
});

test('makeUnreadable keeps absent fields absent and does not wrap twice', () => {
  const contract = mutatorContracts['messages.update'];
  assert.equal(makeUnreadable(contract, {}).content, undefined);
  const once = makeUnreadable(contract, { content: '' });
  assert.equal(openForClient(once.content), '');
  assert.equal(makeUnreadable(contract, once).content, once.content);
});

test('the contract schema still validates the plain body', () => {
  const { schema } = mutatorContracts['messages.update'];
  assert.ok(schema.safeParse({ messageId: 'm1', content: 'hello' }).success);
  assert.ok(!schema.safeParse({ messageId: 'm1', content: 42 }).success);
});
