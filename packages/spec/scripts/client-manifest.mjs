#!/usr/bin/env node
// Prints the client manifest the contracts give (src/client-manifest.ts), as JSON:
//
//   { "<tag>": { "sha256": "<hash of the rules>", "rules": [ {type, value, plaintextFields}, ... ] } }
//
//   node scripts/client-manifest.mjs                    print it
//   node scripts/client-manifest.mjs --gaps             list the routes that get no REQUEST or no
//                                                       RESPONSE rule, and why (JSON)
//   node scripts/client-manifest.mjs --diff <file>      compare with a manifest written by hand
//                                                       ({ "<tag>": [rules] }); exit 1 when they differ
//
// Reads the BUILT package: run `pnpm build` first.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { clientManifestGaps, clientManifestRules, formatClientManifestRule } from '../dist/index.js';

const [flag, file] = process.argv.slice(2);
const generated = clientManifestRules();

if (flag === undefined) {
  const out = Object.fromEntries(
    Object.entries(generated).map(([tag, rules]) => [
      tag,
      { sha256: createHash('sha256').update(rules.map(formatClientManifestRule).join('\n')).digest('hex'), rules },
    ]),
  );
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exit(0);
}
if (flag === '--gaps') {
  process.stdout.write(`${JSON.stringify(clientManifestGaps(), null, 2)}\n`);
  process.exit(0);
}
if (flag !== '--diff' || !file) {
  console.error('usage: client-manifest.mjs [--gaps | --diff <manifest.json>]');
  process.exit(2);
}

// A route is the same route under another parameter name.
const keyOf = (rule) => `${rule.type} ${rule.type !== 'MUTATOR' ? rule.value.replace(/:[^/]+/g, ':param') : rule.value}`;
const fieldsOf = (rule) => [...rule.plaintextFields].sort().join(', ');
const written = JSON.parse(readFileSync(file, 'utf8'));
let differences = 0;
for (const tag of new Set([...Object.keys(generated), ...Object.keys(written)])) {
  const ours = new Map((generated[tag] ?? []).map((rule) => [keyOf(rule), rule]));
  const theirs = new Map((written[tag] ?? []).map((rule) => [keyOf(rule), rule]));
  const lines = [];
  for (const [key, rule] of theirs) {
    if (!ours.has(key)) lines.push(`  - ${key}: no contract gives this rule`);
    else if (fieldsOf(rule) !== fieldsOf(ours.get(key))) lines.push(`  ~ ${key}\n      file:      ${fieldsOf(rule)}\n      contracts: ${fieldsOf(ours.get(key))}`);
  }
  for (const key of ours.keys()) if (!theirs.has(key)) lines.push(`  + ${key}: not in the file`);
  differences += lines.length;
  console.log(`${tag}: ${ours.size} from contracts, ${theirs.size} in the file, ${lines.length} differ`);
  if (lines.length > 0) console.log(lines.join('\n'));
}
process.exit(differences === 0 ? 0 : 1);
