import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

// Imports the BUILT output on purpose, like the other tests here.
import {
  Unreadable,
  reveal,
  revealAsPlaintext,
  makeUnreadable,
  mutatorContracts,
  unreadable,
  unreadableKindOf,
} from '../dist/enc-contracts/index.js';
import { z } from 'zod';

test('an Unreadable shows nothing through any way of printing it', () => {
  const s = Unreadable.make('string', 'hunter2');
  assert.equal(String(s), '<redacted>');
  assert.equal(`${s}`, '<redacted>');
  assert.equal(s + '', '<redacted>');
  assert.equal(JSON.stringify({ s }), '{"s":"<redacted>"}');
  assert.equal(inspect(s), 'Unreadable(<redacted>)');
  assert.equal(inspect({ nested: { s } }), '{ nested: { s: Unreadable(<redacted>) } }');
  assert.deepEqual(Object.keys(s), []);
  assert.deepEqual({ ...s }, {});
  assert.ok(!JSON.stringify(structuredClone({ ...s })).includes('hunter2'));
});

test('reveal returns the value and rejects anything that is not an Unreadable', () => {
  assert.equal(reveal(Unreadable.make('string', 'hunter2')), 'hunter2');
  assert.deepEqual(reveal(Unreadable.make('json', { a: 1 })), { a: 1 });
  assert.throws(() => reveal('hunter2'), TypeError);
  assert.throws(() => reveal({ toString: () => '<redacted>' }), TypeError);
});

test('contracts list their unreadable fields, through .optional() too', () => {
  assert.deepEqual(mutatorContracts['conversations.send'].unreadableFields, ['content']);
  assert.deepEqual(mutatorContracts['messages.update'].unreadableFields, ['content']);
});

test('makeUnreadable wraps only the unreadable fields and leaves the input untouched', () => {
  const body = { messageId: 'm1', content: 'hello' };
  const wrapped = makeUnreadable(mutatorContracts['messages.update'], body);
  assert.ok(wrapped.content instanceof Unreadable);
  assert.equal(reveal(wrapped.content), 'hello');
  assert.equal(wrapped.messageId, 'm1');
  assert.equal(body.content, 'hello');
  assert.equal(JSON.stringify(wrapped), '{"messageId":"m1","content":"<redacted>"}');
});

test('makeUnreadable keeps absent fields absent and does not wrap twice', () => {
  const contract = mutatorContracts['messages.update'];
  assert.equal(makeUnreadable(contract, {}).content, undefined);
  const once = makeUnreadable(contract, { content: '' });
  assert.equal(reveal(once.content), '');
  assert.equal(makeUnreadable(contract, once).content, once.content);
});

test('the contract schema still validates the plain body', () => {
  const { schema } = mutatorContracts['messages.update'];
  assert.ok(schema.safeParse({ messageId: 'm1', content: 'hello' }).success);
  assert.ok(!schema.safeParse({ messageId: 'm1', content: 42 }).success);
});

test('contracts record the kind of each unreadable field', () => {
  assert.deepEqual(mutatorContracts['conversations.send'].fieldKinds, { content: 'string' });
  assert.equal(unreadableKindOf(unreadable.string().optional()), 'string');
  assert.equal(unreadableKindOf(unreadable.json(z.array(z.number())).nullable()), 'json');
  assert.equal(unreadableKindOf(z.string()), undefined);
});

test('a JSON field accepts its value or ciphertext, and wraps it as JSON', () => {
  const schema = z.object({ sections: unreadable.json(z.array(z.object({ title: z.string() }))) });
  const plain = schema.parse({ sections: [{ title: 't' }] });
  assert.ok(plain.sections instanceof Unreadable);
  assert.deepEqual(reveal(plain.sections), [{ title: 't' }]);
  const cipher = `ENC:v1|k1|${'A'.repeat(40)}`;
  assert.equal(reveal(schema.parse({ sections: cipher }).sections), cipher);
  assert.ok(!schema.safeParse({ sections: 'not ciphertext' }).success);
  assert.ok(!schema.safeParse({ sections: [{ name: 't' }] }).success);
});

test('revealAsPlaintext gives ciphertext as it is and plaintext encoded by kind', () => {
  const cipher = `ENC:v1|k1|${'A'.repeat(40)}`;
  assert.equal(revealAsPlaintext(Unreadable.make('json', cipher)), cipher);
  assert.equal(revealAsPlaintext(Unreadable.make('json', { a: 1 })), '\u0000json:{"a":1}');
  assert.equal(revealAsPlaintext(Unreadable.make('string', 'hi')), 'hi');
});
