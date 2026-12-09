import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { clientManifestRules, formatClientManifestRule, mutatorContracts } from '../dist/index.js';

test('every mutator has its rule, and an unreadable field is never listed as plaintext', () => {
  const { default: rules } = clientManifestRules();
  const mutators = rules.filter((rule) => rule.type === 'MUTATOR');
  assert.equal(mutators.length, Object.keys(mutatorContracts).length);
  for (const rule of mutators) {
    const contract = mutatorContracts[rule.value];
    assert.deepEqual([...rule.plaintextFields, ...contract.unreadableFields].sort(), Object.keys(contract.schema.shape).sort(), rule.value);
  }
});

test('a route is in the manifest of the client that calls it', () => {
  const { default: session, apps } = clientManifestRules();
  const values = (rules) => rules.filter((rule) => rule.type === 'REQUEST').map((rule) => rule.value);
  assert.ok(values(session).includes('POST /tickets'));
  assert.ok(values(apps).includes('POST /apps/chat/postMessage'));
  assert.ok(values(apps).includes('POST /tickets/claw'), 'a bot route outside /apps');
  assert.ok(!values(session).some((value) => value.includes('/apps/')));
  assert.equal(apps.filter((rule) => rule.type === 'MUTATOR').length, 0);
});

test('the rules come out the same on every run, one line each', () => {
  const text = (rules) => rules.map(formatClientManifestRule).join('\n');
  assert.equal(text(clientManifestRules().default), text(clientManifestRules().default));
  assert.equal(
    formatClientManifestRule({ type: 'MUTATOR', value: 'role.create', plaintextFields: ['id', 'name'] }),
    '{"type": "MUTATOR", "value": "role.create", "plaintextFields": ["id", "name"]}',
  );
});
