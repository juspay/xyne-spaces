import test from 'node:test';
import assert from 'node:assert/strict';
import { runComposeTemplate } from '../dist/index.js';

const O = '\uE000', C = '\uE001';
const run = (expression, input, values = []) => runComposeTemplate('workflowExpression', { expression, input: JSON.stringify(input), values });

test('workflowExpression: values are put back and the result is text', async () => {
  const input = { trigger: { flag: `${O}v0${C}`, count: 3, note: `id ${O}v1${C}!` } };
  const values = [{ name: 'v0', value: 'refund please' }, { name: 'v1', value: 'abc' }];
  // Text, lists and objects go back as text (sealed by the encryption service); a number or true/false as plain.
  assert.equal(await run('$uppercase(trigger.flag)', input, values), '{"text":"REFUND PLEASE"}');
  assert.equal(await run('trigger.note', input, values), '{"text":"id abc!"}');
  assert.equal(await run('$length(trigger.flag) + trigger.count', input, values), '{"plain":16}');
  assert.equal(await run('$contains(trigger.flag, "refund")', input, values), '{"plain":true}');
  assert.equal(await run('$contains(trigger.flag, "nope")', input, values), '{"plain":false}');
  assert.equal(await run('{"a": trigger.flag, "n": [1, 2]}', input, values), JSON.stringify({ text: '{"a":"refund please","n":[1,2]}' }));
  assert.equal(await run('trigger.missing', input, values), '{"text":""}');
  // Text that reads as a number or true/false is still text: only a computed number or boolean is plain.
  assert.equal(await run('$string($length(trigger.flag))', input, values), '{"text":"13"}');
});

test('workflowExpression: a value is data, never a name or an expression', async () => {
  // A value that looks like a marked name is not looked up again.
  assert.equal(await run('trigger.a', { trigger: { a: `${O}v0${C}` } }, [{ name: 'v0', value: `${O}v1${C}` }, { name: 'v1', value: 'secret' }]), JSON.stringify({ text: `${O}v1${C}` }));
});

test('workflowExpression: the engine rules hold', async () => {
  await assert.rejects(run('$eval("1+1")', {}), /\$eval/);
  await assert.rejects(run('($g := $eval; $g("1"))', {}), /\$eval/);
  await assert.rejects(run('$match("aaa", /a+/)', {}), /Patterns/);
  await assert.rejects(run('$sum', {}), /function/);
  await assert.rejects(run('($f := function($n) { $f($n + 1) }; $f(1))', {}), /workflowExpression/);
  await assert.rejects(run('[1..9999999]', {}), /workflowExpression/);
  await assert.rejects(run('trigger.(', {}), /workflowExpression/);
});

test('workflowExpression: an error names no value', async () => {
  const error = await run('$number(trigger.flag)', { trigger: { flag: `${O}v0${C}` } }, [{ name: 'v0', value: 'my secret text' }]).catch((e) => e);
  assert.ok(error instanceof Error);
  assert.ok(!error.message.includes('my secret text'), error.message);
});
