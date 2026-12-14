import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { api, routeContracts, routeNames } from '../dist/index.js';

test('a route is named by its path in the API tree', () => {
  assert.equal(routeNames.of(api.tickets.actions.bulkTags), 'tickets.actions.bulkTags');
  assert.equal(routeNames.of(api.apps.chat.postMessage), 'apps.chat.postMessage');
});

test('every route has a name, and no two routes share one', () => {
  const contracts = routeContracts(api);
  const names = contracts.map((contract) => routeNames.of(contract));
  assert.ok(names.every((name) => typeof name === 'string' && name.length > 0));
  assert.equal(new Set(names).size, contracts.length);
});

test('two routes whose paths overlap have different names', () => {
  // A request to POST /tickets/bulk-tags matches both paths; the names tell them apart.
  assert.equal(api.tickets.actions.bulkTags.key, 'POST /tickets/bulk-tags');
  assert.equal(api.tickets.update.key, 'POST /tickets/:ticketId');
  assert.equal(routeNames.of(api.tickets.update), 'tickets.update');
});
