import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

// Imports the BUILT output on purpose, like the other tests here.
import {
  UnreadableString,
  copyAtPath,
  defineRequestContract,
  makeUnreadable,
  mutatorContracts,
  parseRequestPath,
  formatRequestPath,
  requestPathsOf,
  routeSpecProblems,
  unreadableString,
} from '../dist/index.js';

test('a field with no unreadableString() under it is listed whole; one with one lists its plaintext children', () => {
  const schema = z.object({
    a: z.object({ b: z.object({ c: unreadableString(), d: z.string(), e: z.string() }) }),
    f: z.object({ g: z.string(), h: z.string() }),
  });
  assert.deepEqual(requestPathsOf(schema), { unreadable: ['a.b.c'], plaintext: ['a.b.d', 'a.b.e', 'f'], problems: [] });
});

test('arrays are named with [], through optional and nullable', () => {
  const schema = z.object({
    items: z.array(z.object({ id: z.string(), text: unreadableString().optional() })).optional(),
    tags: z.array(unreadableString()).nullable(),
    plain: z.array(z.string()),
  });
  assert.deepEqual(requestPathsOf(schema), { unreadable: ['items[].text', 'tags[]'], plaintext: ['items[].id', 'plain'], problems: [] });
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
