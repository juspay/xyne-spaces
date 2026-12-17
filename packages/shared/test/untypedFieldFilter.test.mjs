import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUntypedDynamicFieldFilter } from '../dist/zero/dynamicFieldFilterConditions.js';

const conditions = (values, hashText) => {
  const fev = { where: build => build({ or: (...all) => all, cmp: (...args) => args }) };
  return applyUntypedDynamicFieldFilter(fev, values, hashText);
};

test('a text value matches the old copy or its hash', () => {
  assert.deepEqual(conditions([' Pune '], text => `hash:${text}`), [
    ['actualFieldValue', '=', '" Pune "'],
    ['textHash', '=', 'hash:Pune'],
  ]);
});

test('the browser, which has no hash key, matches the text itself', () => {
  assert.deepEqual(conditions(['50%'], null), [
    ['actualFieldValue', '=', '"50%"'],
    ['textValue', 'ILIKE', '50\\%'],
  ]);
});

test('numbers, booleans and blanks match only the old copy', () => {
  assert.deepEqual(conditions([5, true, ''], text => text), [
    ['actualFieldValue', '=', 5],
    ['actualFieldValue', '=', true],
    ['actualFieldValue', '=', '""'],
  ]);
});
