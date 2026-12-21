#!/usr/bin/env node
// Every route contract in the API table is well formed (routeSpecProblems: method, path, cookies,
// sourceToDerived, and a body a manifest rule can name), and every mutator contract's args can be
// named by a manifest rule (requestPathsOf: no unreadableString() inside a record, union or lazy
// schema, and no field the plaintext list names keyed by anything but letters, digits and _).
//
// A mutator contract with a problem already throws where it is defined; a route contract does not
// (a bad spec must not stop the backend from starting), so without this a bad route reaches main.
//
// Reads the built @xyne/spec (packages/spec/dist). The script is owned in .github/CODEOWNERS.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { api, mutatorContracts, requestPathsOf, routeContracts, routeSpecProblems } = await import(
  pathToFileURL(join(REPO_ROOT, 'packages/spec/dist/index.js')).href
);

const routes = routeContracts(api);
const found = [
  ...routes.flatMap((contract) => routeSpecProblems(contract).map((problem) => `${contract.key}: ${problem}`)),
  ...Object.entries(mutatorContracts).flatMap(([name, contract]) => requestPathsOf(contract.schema).problems.map((problem) => `mutator ${name}: ${problem}`)),
];

if (found.length > 0) {
  console.error('❌ Request contracts:');
  for (const problem of found) console.error(`    ${problem}`);
  process.exit(1);
}

console.log(`✅ Request contracts: ${routes.length} routes and ${Object.keys(mutatorContracts).length} mutators are well formed.`);
