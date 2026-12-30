import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

// Imports the BUILT output on purpose, like the other tests here.
import {
  UnreadableString,
  api,
  copyAtPath,
  defineRequestContract,
  encryptedTexts,
  makeUnreadable,
  mutatorContracts,
  parseRequestPath,
  formatRequestPath,
  indexedPath,
  requestPathsOf,
  routeSpecProblems,
  unreadableString,
} from '../dist/index.js';

test('a field with no unreadableString() under it is listed whole; one with one lists its plaintext children', () => {
  const schema = z.object({
    a: z.object({ b: z.object({ c: unreadableString(), d: z.string(), e: z.string() }) }),
    f: z.object({ g: z.string(), h: z.string() }),
  });
  assert.deepEqual(requestPathsOf(schema), { unreadable: ['a.b.c'], encryptedTexts: [], plaintext: ['a.b.d', 'a.b.e', 'f'], problems: [] });
});

test('arrays are named with [], through optional and nullable', () => {
  const schema = z.object({
    items: z.array(z.object({ id: z.string(), text: unreadableString().optional() })).optional(),
    tags: z.array(unreadableString()).nullable(),
    plain: z.array(z.string()),
  });
  assert.deepEqual(requestPathsOf(schema), { unreadable: ['items[].text', 'tags[]'], encryptedTexts: [], plaintext: ['items[].id', 'plain'], problems: [] });
});

test('top-level fields are listed one by one, as before', () => {
  for (const contract of [mutatorContracts['conversations.send'], mutatorContracts['messages.update']]) {
    const { unreadable, plaintext } = requestPathsOf(contract.schema);
    assert.deepEqual(unreadable, ['content']);
    assert.ok(plaintext.every((path) => !path.includes('.') && !path.includes('[')));
  }
});

test('an unreadableString() a rule cannot name without * is refused where the contract is built', () => {
  const record = z.object({ m: z.record(z.string(), unreadableString()) });
  const union = z.object({ u: z.union([z.object({ x: unreadableString() }), z.string()]) });
  assert.equal(requestPathsOf(record).problems.length, 1);
  assert.equal(requestPathsOf(union).problems.length, 1);
  assert.throws(() => defineRequestContract({ schema: record }), /record/);
  assert.ok(routeSpecProblems({ method: 'POST', path: '/x', body: union, sourceToDerived: {} }).some((problem) => problem.includes('union')));
  // A record or union with nothing unreadable in it is plaintext, listed whole.
  assert.deepEqual(requestPathsOf(z.object({ m: z.record(z.string(), z.string()) })).plaintext, ['m']);
});

test('a field the list must name refuses a key that is not a name; keys under a field listed whole are free', () => {
  const dotted = z.object({ 'a.b': z.object({ c: unreadableString(), d: z.string() }) });
  const nested = z.object({ a: z.object({ 'x-y': z.string(), c: unreadableString() }) });
  assert.equal(requestPathsOf(dotted).problems.length, 1);
  assert.match(requestPathsOf(nested).problems[0], /^a: field "x-y"/);
  assert.throws(() => defineRequestContract({ schema: dotted }), /a\.b/);
  assert.ok(routeSpecProblems({ method: 'POST', path: '/x', body: z.object({ 'x-y': z.string() }), sourceToDerived: {} }).some((problem) => problem.includes('x-y')));
  assert.deepEqual(requestPathsOf(z.object({ m: z.object({ 'a.b': z.string() }), c: unreadableString() })), { unreadable: ['c'], encryptedTexts: [], plaintext: ['m'], problems: [] });
});

test('paths: names joined with ".", [] per array level, no *', () => {
  assert.deepEqual(parseRequestPath('a.b.d'), ['a', 'b', 'd']);
  assert.deepEqual(parseRequestPath('m[][].x'), ['m', '[]', '[]', 'x']);
  assert.equal(formatRequestPath(['m', '[]', '[]', 'x']), 'm[][].x');
  for (const bad of ['a.*.b', '*', '', 'a..b', '[].id', 'a.b[]x']) assert.equal(parseRequestPath(bad), undefined, bad);
});

test('makeUnreadable wraps nested unreadable fields and leaves the input untouched', () => {
  const contract = defineRequestContract({
    schema: z.object({ a: z.object({ c: unreadableString(), d: z.string() }), items: z.array(z.object({ id: z.string(), text: unreadableString().optional() })) }),
  });
  const body = { a: { c: 'secret', d: 'D' }, items: [{ id: '1', text: 't' }, { id: '2' }] };
  const wrapped = makeUnreadable(contract, body);
  assert.ok(wrapped.a.c instanceof UnreadableString);
  assert.equal(wrapped.a.d, 'D');
  assert.ok(wrapped.items[0].text instanceof UnreadableString);
  assert.equal(wrapped.items[1].text, undefined);
  assert.equal(body.a.c, 'secret');
  assert.equal(makeUnreadable(contract, wrapped).a.c, wrapped.a.c);
});

test('copyAtPath puts back the values as sent, element by element', () => {
  const parsed = { items: [{ id: '1', text: 'parsed' }, { id: '2', text: 'parsed' }] };
  const sent = { items: [{ id: '1', text: 'sent-1' }, { id: '2', text: 'sent-2' }] };
  assert.deepEqual(copyAtPath(parsed, sent, ['items', '[]', 'text']), sent);
  assert.equal(parsed.items[0].text, 'parsed');
});

test('a union of objects is named field by field; a field unreadable in one option and plaintext in another is refused', () => {
  const ok = z.object({
    values: z.array(z.discriminatedUnion('op', [
      z.object({ op: z.literal('create'), id: z.string(), textValue: unreadableString().optional() }),
      z.object({ op: z.literal('update'), valueId: z.string(), textValue: unreadableString().optional() }),
    ])),
  });
  assert.deepEqual(requestPathsOf(ok), { unreadable: ['values[].textValue'], encryptedTexts: [], plaintext: ['values[].id', 'values[].op', 'values[].valueId'], problems: [] });
  const clash = z.object({ v: z.union([z.object({ t: unreadableString() }), z.object({ t: z.string() })]) });
  assert.equal(requestPathsOf(clash).problems.length, 1);
});

test('a nested unreadable field may have facts, filed per element under its indexed path', () => {
  const contract = defineRequestContract({
    schema: z.object({ values: z.array(z.object({ textValue: unreadableString().optional() })) }),
    sourceToDerived: { 'values[].textValue': {} },
  });
  assert.deepEqual(Object.keys(contract.sourceToDerived), ['values[].textValue']);
  assert.equal(indexedPath('values[].textValue', [2]), 'values[2].textValue');
  assert.equal(indexedPath('a[].b[].c', [1, 0]), 'a[1].b[0].c');
  assert.throws(() => defineRequestContract({ schema: z.object({ x: z.string() }), sourceToDerived: { x: {} } }), /not unreadableString/);
});

test('a field whose texts are each encrypted is neither listed as plaintext nor one unreadable value', () => {
  const answer = encryptedTexts(z.record(z.string(), z.unknown()));
  const schema = z.object({ answer: answer.optional(), a: z.object({ b: answer, c: z.number() }) });
  assert.deepEqual(requestPathsOf(schema), { unreadable: [], encryptedTexts: ['answer', 'a.b'], plaintext: ['a.c'], problems: [] });
  assert.equal(requestPathsOf(z.object({ m: z.record(z.string(), answer) })).problems.length, 1);
  for (const callback of [api.internal.workflowClawCallback, api.internal.automationClawCallback, api.internal.autodraftCallback]) {
    assert.deepEqual(requestPathsOf(callback.body), {
      unreadable: ['result', 'error'],
      encryptedTexts: ['resultJson'],
      plaintext: ['filesNotSent', 'sessionId', 'status', 'toolsUsed'],
      problems: [],
    });
  }
});
