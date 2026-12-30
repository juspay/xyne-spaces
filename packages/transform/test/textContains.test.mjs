import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runComposeTemplate } from '../dist/index.js';

const match = async (text, needles, mode, caseSensitive = true) =>
  JSON.parse(await runComposeTemplate('textContains', { text, needles, caseSensitive, ...(mode && { mode }) }));

describe('textContains', () => {
  it('matches anywhere by default, the whole text, its start or its end', async () => {
    assert.deepEqual(await match('please refund me', ['refund', 'me', 'x']), ['refund', 'me']);
    assert.deepEqual(await match('please refund me', ['please refund me', 'please'], 'equals'), ['please refund me']);
    assert.deepEqual(await match('please refund me', ['please', 'me'], 'startsWith'), ['please']);
    assert.deepEqual(await match('please refund me', ['please', 'me'], 'endsWith'), ['me']);
  });

  it('is case-insensitive unless asked', async () => {
    assert.deepEqual(await match('Refund', ['REFUND'], 'endsWith', false), ['REFUND']);
    assert.deepEqual(await match('Refund', ['REFUND'], 'endsWith', true), []);
  });

  it('compares a text that is a number with a number', async () => {
    assert.deepEqual(await match('42', ['10', '42', '100'], 'gt'), ['10']);
    assert.deepEqual(await match('42', ['10', '42', '100'], 'gte'), ['10', '42']);
    assert.deepEqual(await match('42', ['10', '42', '100'], 'lt'), ['100']);
    assert.deepEqual(await match('42', ['10', '42', '100'], 'lte'), ['42', '100']);
    assert.deepEqual(await match(' 9.5 ', ['9'], 'gt'), ['9']);
  });

  it('never orders text that is not a number', async () => {
    assert.deepEqual(await match('abc', ['abb', '1'], 'gt'), []);
    assert.deepEqual(await match('', ['-1'], 'gt'), []);
    assert.deepEqual(await match('5', ['abc', ''], 'gt'), []);
  });

  it('never orders a number that is not finite, whatever its case', async () => {
    assert.deepEqual(await match('Infinity', ['5'], 'gt', true), []);
    assert.deepEqual(await match('5', ['Infinity', '-Infinity'], 'lt', true), []);
  });
});

it('joinText makes an agent\'s markdown HTML, without its citations', async () => {
  const sealed = 'Hi **Asha**,\n\nIt ships today. [clf-tool.1#2]<citation id="1">{"a":1}</citation>';
  const html = await runComposeTemplate('joinText', { parts: [{ sealed, steps: ['stripCitations', 'markdownToHtml'] }] });
  assert.equal(html, '<p>Hi <strong>Asha</strong>,</p>\n<p>It ships today. </p>\n');
});
