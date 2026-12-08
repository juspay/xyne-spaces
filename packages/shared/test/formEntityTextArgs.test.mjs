import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { derivedNames, mutatorContracts, UnreadableString } from '../dist/enc-contracts/index.js';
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
  for (const name of ['create', 'createV2', 'update', 'upsertMany']) {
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
