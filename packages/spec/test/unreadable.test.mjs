import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

// Imports the BUILT output on purpose, like the other tests here.
import {
  AnyUnreadable,
  Unreadable,
  openForClient,
  openForEncryptionService,
  makeUnreadable,
  mutatorContracts,
  UnreadableMisuse,
  redactUnreadable,
  unreadable,
  unreadableKindOf,
} from '../dist/index.js';
import { z } from 'zod';

test('an Unreadable shows nothing through any way of printing it', () => {
  const s = Unreadable.text('hunter2');
  // Used as text it throws, so a mistake fails loudly instead of sending "<redacted>" somewhere.
  assert.throws(() => String(s), UnreadableMisuse);
  assert.throws(() => `${s}`, UnreadableMisuse);
  assert.throws(() => s + '', UnreadableMisuse);
  assert.throws(() => JSON.stringify({ s }), UnreadableMisuse);
  // Debug printing and the logger's redaction still show nothing.
  assert.deepEqual(redactUnreadable({ s }), { s: '<redacted>' });
  assert.equal(inspect(s), 'Unreadable(<redacted>)');
  assert.equal(inspect({ nested: { s } }), '{ nested: { s: Unreadable(<redacted>) } }');
  assert.deepEqual(Object.keys(s), []);
  assert.deepEqual({ ...s }, {});
  assert.ok(!JSON.stringify(structuredClone({ ...s })).includes('hunter2'));
});

test('a door returns the value and rejects anything that is not an Unreadable', () => {
  assert.equal(openForClient(Unreadable.text('hunter2')), 'hunter2');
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
  assert.ok(wrapped.content instanceof AnyUnreadable);
  assert.equal(openForClient(wrapped.content), 'hello');
  assert.equal(wrapped.messageId, 'm1');
  assert.equal(body.content, 'hello');
  assert.throws(() => JSON.stringify(wrapped), UnreadableMisuse);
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

test('a door gives a JSON value as it is held', () => {
  assert.deepEqual(openForClient(Unreadable.json({ a: 1 })), { a: 1 });
});

test('contracts record the kind of each unreadable field', () => {
  assert.deepEqual(mutatorContracts['conversations.send'].fieldKinds, { content: 'string' });
  assert.equal(unreadableKindOf(unreadable.text().optional()), 'string');
  assert.equal(unreadableKindOf(unreadable.json(z.array(z.number())).nullable()), 'json');
  assert.equal(unreadableKindOf(z.string()), undefined);
});

test('a JSON field accepts its value or ciphertext, and wraps it as JSON', () => {
  const schema = z.object({ sections: unreadable.json(z.array(z.object({ title: z.string() }))) });
  const plain = schema.parse({ sections: [{ title: 't' }] });
  assert.ok(plain.sections instanceof AnyUnreadable);
  assert.deepEqual(openForClient(plain.sections), [{ title: 't' }]);
  const cipher = `ENC:v1|k1|${'A'.repeat(40)}`;
  assert.equal(openForClient(schema.parse({ sections: cipher }).sections), cipher);
  assert.ok(!schema.safeParse({ sections: 'not ciphertext' }).success);
  assert.ok(!schema.safeParse({ sections: [{ name: 't' }] }).success);
});

test('the encryption service door gives ciphertext as it is and plaintext encoded by kind', () => {
  const cipher = `ENC:v1|k1|${'A'.repeat(40)}`;
  assert.equal(openForEncryptionService(Unreadable.json(cipher)), cipher);
  assert.equal(openForEncryptionService(Unreadable.json({ a: 1 })), '\u0000json:{"a":1}');
  assert.equal(openForEncryptionService(Unreadable.text('hi')), 'hi');
});
