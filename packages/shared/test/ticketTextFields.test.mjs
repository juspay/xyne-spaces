import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketCreateFieldValues } from '../dist/utils/ticketTextFields.js';

const fields = [
  { fieldName: 'City', fieldType: 'STRING' },
  { fieldName: 'Priority', fieldType: 'SINGLE_SELECT' },
];
const values = { City: 'Chennai', Priority: 'High', releaseRepos: '[]' };

test('text fields go apart once form field text is sealed', () => {
  assert.deepEqual(ticketCreateFieldValues(fields, values, true), {
    dynamicFields: { Priority: 'High', releaseRepos: '[]' },
    textFields: '{"City":"Chennai"}',
  });
});

test('every value stays in dynamicFields until then', () => {
  assert.deepEqual(ticketCreateFieldValues(fields, values, false), { dynamicFields: values });
});

test('no textFields when no text was typed', () => {
  assert.deepEqual(ticketCreateFieldValues(fields, { Priority: 'High' }, true), { dynamicFields: { Priority: 'High' } });
});
