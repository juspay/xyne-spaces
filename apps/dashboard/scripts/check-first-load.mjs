import { readFileSync, statSync } from 'node:fs';

const DEFAULT_BUDGET_MB = 19;

const dist = new URL('../dist/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('.vite/manifest.json', dist), 'utf8'));

const seen = new Set();
const walk = (key) => {
  if (seen.has(key)) return;
  seen.add(key);
  for (const next of manifest[key]?.imports ?? []) walk(next);
};
walk('index.html');

const chunks = [...seen]
  .map((key) => ({ file: manifest[key].file, bytes: statSync(new URL(manifest[key].file, dist)).size }))
  .sort((a, b) => b.bytes - a.bytes);
const total = chunks.reduce((sum, c) => sum + c.bytes, 0);
const mb = (bytes) => (bytes / 1048576).toFixed(2);

const budgetMB = Number(process.env.FIRST_LOAD_BUDGET_MB ?? DEFAULT_BUDGET_MB);
console.log(`First-load JS: ${mb(total)} MB in ${chunks.length} chunks (budget ${budgetMB} MB)`);
for (const c of chunks.slice(0, 10)) console.log(`  ${mb(c.bytes).padStart(7)} MB  ${c.file}`);

if (total > budgetMB * 1048576) {
  console.error(`First-load JS is over budget by ${mb(total - budgetMB * 1048576)} MB.`);
  process.exit(1);
}
