import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { api, clientManifestGaps, clientManifestRules, formatClientManifestRule, mutatorContracts, routeContracts, unreadableResponsePaths } from '../dist/index.js';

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

test('an answer gets a RESPONSE rule listing its plaintext strings, never an unreadable one', () => {
  const rules = Object.values(clientManifestRules()).flat().filter((rule) => rule.type === 'RESPONSE');
  const contracts = new Map(routeContracts(api).map((contract) => [contract.key, contract]));
  const path = /^(([A-Za-z_]\w*|\*)(\[\])*|(\[\])+)(\.([A-Za-z_]\w*|\*)(\[\])*)*$/;
  let unreadable = 0;
  for (const rule of rules) {
    for (const listed of rule.plaintextFields) assert.match(listed, path, rule.value);
    assert.deepEqual(rule.plaintextFields, [...new Set(rule.plaintextFields)].sort(), rule.value);
    for (const segments of unreadableResponsePaths(contracts.get(rule.value))) {
      const hidden = segments.reduce((text, segment) => (segment === '[]' ? `${text}[]` : text === '' ? segment : `${text}.${segment}`), '');
      unreadable += 1;
      for (const listed of rule.plaintextFields) {
        assert.ok(hidden !== listed && !hidden.startsWith(`${listed}.`) && !hidden.startsWith(`${listed}[]`), `${rule.value}: "${listed}" covers the unreadable "${hidden}"`);
      }
    }
  }
  assert.ok(rules.length > 0 && unreadable > 0);
});

test('an answer paths cannot describe has no RESPONSE rule, and says why', () => {
  const rules = clientManifestRules();
  const gaps = clientManifestGaps();
  assert.ok(gaps.length > 0);
  for (const gap of gaps) {
    assert.ok(gap.why.length > 0, gap.route);
    assert.ok(!rules[gap.tag].some((rule) => rule.type === 'RESPONSE' && rule.value === gap.route), gap.route);
  }
});
