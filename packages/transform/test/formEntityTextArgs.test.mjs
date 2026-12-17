import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { derivedNames, mutatorContracts, UnreadableString } from '@xyne/spec';
import { runExtractors, setTextHashKey, textHash } from '../dist/extract.js';
import { toFormEntityValueArgs } from '../dist/utils/formEntityValueColumns.js';

const args = {
  id: 'v1', entityId: 't1', entityType: 'TICKET', fieldId: 'f1', formId: 'form1', timestamp: 1,
  formEntityValueId: 'v1', updatedAt: 1, newValue: [],
};

for (const name of ['formEntityValue.createV3', 'formEntityValue.updateV2']) {
  test(`${name} makes textValue unreadable, derives its hash and takes other types in newValue`, () => {
    const contract = mutatorContracts[name];
    assert.deepEqual([...contract.unreadableFields], ['textValue']);
    assert.deepEqual(derivedNames(contract), { textValue: ['textHash'] });
    assert.ok(contract.schema.parse({ ...args, textValue: 'Pune' }).textValue instanceof UnreadableString);
    assert.equal(contract.schema.parse({ ...args, textValue: null }).textValue, null);
    assert.deepEqual(contract.schema.parse({ ...args, newValue: ['High'] }).newValue, ['High']);
  });
}

test('the other form value mutators encrypt nothing', () => {
  for (const name of ['create', 'createV2', 'update']) {
    assert.deepEqual([...mutatorContracts[`formEntityValue.${name}`].unreadableFields], []);
  }
});

test('only a STRING value goes in textValue, trimmed, null when blank', () => {
  assert.deepEqual(toFormEntityValueArgs('STRING', [' Pune ']), { newValue: [], textValue: 'Pune' });
  assert.deepEqual(toFormEntityValueArgs('STRING', ['  ']), { newValue: [], textValue: null });
  for (const type of ['NUMBER', 'BOOLEAN', 'DATE', 'SINGLE_SELECT', 'TICKET', 'DOC', 'MULTI_SELECT', 'USER']) {
    assert.deepEqual(toFormEntityValueArgs(type, ['x']), { newValue: ['x'] });
  }
});

for (const name of ['formEntityValue.upsertMany', 'nonLinear.transition']) {
  test(`${name} makes textValues unreadable and derives its hashes`, () => {
    const contract = mutatorContracts[name];
    assert.deepEqual([...contract.unreadableFields], ['textValues']);
    assert.deepEqual(derivedNames(contract), { textValues: ['textHashes'] });
  });
}

test('upsertMany still refuses a value that appears twice', () => {
  const value = { op: 'update', formEntityValueId: 'v1', newValue: [] };
  const { schema } = mutatorContracts['formEntityValue.upsertMany'];
  const save = { entityId: 't1', entityType: 'TICKET', formId: 'form1', timestamp: 1, textValues: '{"v1":"Pune"}' };
  assert.ok(schema.parse({ ...save, values: [value] }).textValues instanceof UnreadableString);
  assert.equal(schema.safeParse({ ...save, values: [value, value] }).success, false);
});

test('textHashes hashes each text by key and leaves blank ones out', () => {
  setTextHashKey('ab'.repeat(32));
  const { textHashes } = runExtractors(JSON.stringify({ v1: ' Pune ', v2: '  ' }), ['textHashes']);
  assert.deepEqual(textHashes, { v1: textHash('pune') });
});
