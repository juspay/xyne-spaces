import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { derivedNames, mutatorContracts, UnreadableString } from '../dist/enc-contracts/index.js';
import { toFormEntityValueArgs } from '../dist/utils/formEntityValueColumns.js';

for (const name of ['formEntityValue.create', 'formEntityValue.createV2', 'formEntityValue.update']) {
  test(`${name} encrypts textValue, derives its hash and still accepts a request without it`, () => {
    const contract = mutatorContracts[name];
    assert.deepEqual([...contract.unreadableFields], ['textValue']);
    assert.deepEqual(derivedNames(contract), { textValue: ['textHash'] });

    const args = {
      id: 'v1', entityId: 't1', entityType: 'TICKET', fieldId: 'f1', formId: 'form1', timestamp: 1,
      formEntityValueId: 'v1', updatedAt: 1, newValue: ['Pune'],
    };
    assert.equal(contract.schema.parse(args).textValue, undefined);
    assert.equal(contract.schema.parse({ ...args, textValue: null }).textValue, null);
    assert.ok(contract.schema.parse({ ...args, textValue: 'Pune' }).textValue instanceof UnreadableString);
  });
}

test('only a STRING value goes in textValue, trimmed, null when blank', () => {
  assert.deepEqual(toFormEntityValueArgs('STRING', [' Pune ']), { newValue: [], textValue: 'Pune' });
  assert.deepEqual(toFormEntityValueArgs('STRING', ['  ']), { newValue: [], textValue: null });
  assert.deepEqual(toFormEntityValueArgs('STRING', []), { newValue: [], textValue: null });
  assert.deepEqual(toFormEntityValueArgs('SINGLE_SELECT', ['High']), { newValue: ['High'] });
});
