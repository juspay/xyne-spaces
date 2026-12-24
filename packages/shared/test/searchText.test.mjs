import test from 'node:test';
import assert from 'node:assert/strict';

import { highlightText } from '../dist/utils/searchHighlight.js';
import { prepareSearchText } from '../dist/utils/searchText.js';

test('a typed query is made ready for Vespa, with what the backend cannot read from it', () => {
  assert.deepEqual(prepareSearchText('  refund  failed? '), {
    text: 'refund  failed\\?', exactMatch: false, wordCount: 2, semantic: true,
  });
  assert.deepEqual(prepareSearchText('Q&A'), { text: 'Q\\&A', exactMatch: false, wordCount: 1, semantic: false });
  assert.deepEqual(prepareSearchText(''), { text: '', exactMatch: false, wordCount: 0, semantic: false });
});

test('a quoted query is an exact phrase, without its quotes, where quotes have a meaning', () => {
  assert.deepEqual(prepareSearchText('" is the payment "'), {
    text: 'is the payment', exactMatch: true, wordCount: 3, semantic: true,
  });
  assert.deepEqual(prepareSearchText('"payment"', { phrases: false }), {
    text: '\\"payment\\"', exactMatch: false, wordCount: 1, semantic: true,
  });
  assert.equal(prepareSearchText('""').exactMatch, false);
});

test('a query with no letter or digit Vespa can parse has no text, but keeps its word count', () => {
  assert.deepEqual(prepareSearchText('?? !!'), { text: '', exactMatch: false, wordCount: 2, semantic: true });
});

test('searched words are marked in any script, and symbols separate them', () => {
  assert.equal(highlightText('see XYNE-17198 now', 'xyne-17198'), 'see <hi>XYNE</hi>-<hi>17198</hi> now');
  assert.equal(highlightText('कल भुगतान विफल', 'भुगतान'), 'कल <hi>भुगतान</hi> विफल');
  assert.equal(highlightText('ask @Asha Rao about the refund', 'refund', ['Asha Rao']), 'ask <hi>@Asha Rao</hi> about the <hi>refund</hi>');
});
