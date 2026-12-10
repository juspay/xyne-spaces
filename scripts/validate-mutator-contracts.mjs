#!/usr/bin/env node
// Every Zero mutator has its contract in @xyne/spec, and the three lists of mutator names agree:
//
//   packages/spec/src/contract/mutators.ts      mutatorContracts (the contract: zod args, unreadable fields)
//   apps/backend/src/zero/mutators.ts           the server mutators (authoritative)
//   packages/shared/src/zero/mutators.ts        the client twins (optimistic)
//
// The backend's types already refuse a server mutator that is not a contract mutator
// (contractMutators() in zero/encryptedMutation.ts). This script catches what types cannot: a
// contract with no server mutator, and a client twin without the other two (or the reverse).
//
// Names are read from the source (the object literals' keys), so it needs no build and no database.
// KNOWN_DIFFERENCES holds the differences that existed when this check was added: each must still
// differ (fix one, then remove its line), and nothing may be added to it without the owners'
// review (.github/CODEOWNERS). Runs in the backend prebuild (CI) and the pre-commit hook.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(REPO_ROOT, 'apps/backend/package.json'));
const ts = require('typescript');

const SPEC = 'packages/spec/src/contract/mutators.ts';
const SERVER = 'apps/backend/src/zero/mutators.ts';
const CLIENT = 'packages/shared/src/zero/mutators.ts';

/** `name: list`, the lists (spec, server, client, in that order) the name is missing from. */
const KNOWN_DIFFERENCES = new Map([
  // Server mutators (with contracts) the client never calls through Zero.
  ['calls.initiate', 'client'],
  ['calls.join', 'client'],
  ['calls.leave', 'client'],
]);

function parse(file) {
  return ts.createSourceFile(file, readFileSync(join(REPO_ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true);
}

function keyOf(property) {
  const name = property.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  throw new Error(`unexpected key ${name.getText()}`);
}

/** The dotted names of the leaves of the object literal passed to defineMutators(...). */
function mutatorNames(file) {
  const names = [];
  const walk = (object, prefix) => {
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) {
        throw new Error(`${file}: ${property.getText().slice(0, 60)} is not \`name: value\`; mutators must be listed literally`);
      }
      const name = prefix + keyOf(property);
      let value = property.initializer;
      if (ts.isObjectLiteralExpression(value)) walk(value, `${name}.`);
      else names.push(name);
    }
  };
  let found = false;
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'defineMutators') {
      let argument = node.arguments[0];
      // The server wraps its tree: defineMutators(contractMutators({ ... })).
      if (argument && ts.isCallExpression(argument) && argument.expression.getText() === 'contractMutators') argument = argument.arguments[0];
      if (!argument || !ts.isObjectLiteralExpression(argument)) throw new Error(`${file}: defineMutators must get an object literal`);
      walk(argument, '');
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  if (!found) throw new Error(`${file}: no defineMutators({ ... }) found`);
  return new Set(names);
}

/** The keys of `export const mutatorContracts = { ... }`. */
function contractNames(file) {
  let names;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'mutatorContracts') {
      let value = node.initializer;
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression?.(value))) value = value.expression;
      if (!value || !ts.isObjectLiteralExpression(value)) throw new Error(`${file}: mutatorContracts must be an object literal`);
      names = new Set(value.properties.map((property) => keyOf(property)));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  if (!names) throw new Error(`${file}: no mutatorContracts found`);
  return names;
}

const lists = { spec: contractNames(SPEC), server: mutatorNames(SERVER), client: mutatorNames(CLIENT) };
const all = new Set([...lists.spec, ...lists.server, ...lists.client]);
const problems = [];

for (const name of [...all].sort()) {
  const missing = Object.keys(lists).filter((list) => !lists[list].has(name)).join(',');
  const known = KNOWN_DIFFERENCES.get(name);
  if (missing && missing !== known) {
    problems.push(`${name}: missing from ${missing}${known ? ` (known: missing from ${known})` : ''}`);
  } else if (!missing && known) {
    problems.push(`${name}: now in all three lists; remove it from KNOWN_DIFFERENCES`);
  }
}
for (const name of KNOWN_DIFFERENCES.keys()) {
  if (!all.has(name)) problems.push(`${name}: no longer in any list; remove it from KNOWN_DIFFERENCES`);
}

if (problems.length > 0) {
  console.error('❌ Mutator contracts: the spec, server and client mutator lists disagree');
  for (const problem of problems) console.error(`    ${problem}`);
  console.error('');
  console.error(`  A mutator needs all three: its contract in ${SPEC}, the server mutator`);
  console.error(`  (defineContractMutator('<name>', ...)) in ${SERVER}, and the client twin in ${CLIENT}.`);
  process.exit(1);
}

console.log(`✅ Mutator contracts: ${lists.server.size} server mutators, each with its contract in @xyne/spec and its client twin (${KNOWN_DIFFERENCES.size} known differences).`);
