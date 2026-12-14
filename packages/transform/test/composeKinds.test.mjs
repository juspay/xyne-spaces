import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { runComposeTemplate } from '../dist/index.js';

test('compose decodes an unreadable value nested in a union by the kind it is marked with', () => {
  assert.equal(runComposeTemplate('joinText', { parts: ['a', { sealed: 'b' }] }), 'ab');
});

test('compose refuses a nested unreadable value of another kind', () => {
  assert.throws(
    () => runComposeTemplate('joinText', { parts: [{ sealed: '\u0000json:{"a":1}' }] }),
    /is json, the template takes string/,
  );
});
