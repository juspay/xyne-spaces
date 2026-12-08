#!/usr/bin/env node
/**
 * Checks that a host's CSS defines every token @xyne/ui components rely on.
 *
 *   node packages/xyne-ui/scripts/check-tokens.mjs <file.css> [more.css …]
 *
 * For each name in src/tokens/contract.ts (e.g. --color-primary) it checks:
 *   1. the name is declared in an @theme block (any flavor: inline, reference…);
 *   2. every variable its value reads (e.g. --primary in hsl(var(--primary)))
 *      is declared in a :root block or in every [data-theme="…"] block.
 *
 * Values and formats are the host's business; only names are checked.
 * Exits 1 and lists what is missing, per theme, when a check fails.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { REQUIRED_TOKENS } = await import(path.join(here, "../src/tokens/contract.ts"));

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: check-tokens.mjs <file.css> [more.css …]");
  process.exit(2);
}

/** Splits CSS into rules: { selector, decls, atRules } with the at-rules it sits in. */
function parseRules(css) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const stack = [];
  let buf = "";
  for (const ch of src) {
    if (ch === "{") {
      stack.push({ selector: buf.trim(), body: "" });
      buf = "";
    } else if (ch === "}") {
      const node = stack.pop();
      if (!node) continue;
      node.body += buf;
      buf = "";
      const decls = new Map();
      for (const m of node.body.matchAll(/(--[\w-]+)\s*:\s*([^;]*)(?:;|$)/g)) decls.set(m[1], m[2].trim());
      rules.push({ selector: node.selector, decls, atRules: stack.map((s) => s.selector).filter((s) => s.startsWith("@")) });
    } else if (ch === ";" && stack.length) {
      stack[stack.length - 1].body += buf + ";";
      buf = "";
    } else {
      buf += ch;
    }
  }
  return rules;
}

const rules = files.flatMap((f) => parseRules(fs.readFileSync(f, "utf8")));

// 1. Names declared in @theme blocks.
const themeDecls = new Map();
for (const r of rules) if (r.selector.startsWith("@theme")) for (const [k, v] of r.decls) themeDecls.set(k, v);

// 2. Theme blocks: rules whose whole selector is :root and/or [data-theme="…"].
const rootDecls = new Set();
const themes = new Map(); // theme name → Set of declared variables
for (const r of rules) {
  if (r.selector.startsWith("@")) continue;
  const parts = r.selector.split(",").map((s) => s.trim());
  if (!parts.every((p) => p === ":root" || /^\[data-theme=["']?[\w-]+["']?\]$/.test(p))) continue;
  // A block that is `:root` alone holds shared values (e.g. --radius). In
  // `:root, [data-theme="classic"]` the values belong to that theme, so other
  // themes still have to declare their own.
  if (parts.length === 1 && parts[0] === ":root") {
    for (const k of r.decls.keys()) rootDecls.add(k);
    continue;
  }
  for (const p of parts) {
    if (p === ":root") continue;
    const name = p.match(/data-theme=["']?([\w-]+)/)[1];
    if (!themes.has(name)) themes.set(name, new Set());
    for (const k of r.decls.keys()) themes.get(name).add(k);
  }
}

/** Variables a @theme value ultimately reads, following other @theme names. */
function leafVars(name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const value = themeDecls.get(name) ?? "";
  return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].flatMap(([, v]) =>
    themeDecls.has(v) && !rootDecls.has(v) && ![...themes.values()].some((t) => t.has(v)) ? leafVars(v, seen) : [v],
  );
}

const problems = [];
for (const token of Object.keys(REQUIRED_TOKENS)) {
  if (!themeDecls.has(token)) {
    problems.push(`${token}: not declared in any @theme block`);
    continue;
  }
  for (const v of leafVars(token)) {
    if (rootDecls.has(v)) continue;
    const missing = [...themes].filter(([, decls]) => !decls.has(v)).map(([t]) => t);
    if (themes.size === 0) problems.push(`${token}: reads ${v}, which no :root or [data-theme] block declares`);
    else if (missing.length) problems.push(`${token}: reads ${v}, missing in theme ${missing.join(", ")}`);
  }
}

const themeList = [...themes.keys()].join(", ") || "none";
if (problems.length) {
  console.error(`@xyne/ui token check failed (${files.join(", ")}; themes: ${themeList})`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error(`\nRequired names live in packages/xyne-ui/src/tokens/contract.ts; defaults in src/styles/tokens.css.`);
  process.exit(1);
}
console.log(`✓ @xyne/ui tokens: ${Object.keys(REQUIRED_TOKENS).length} names defined (themes: ${themeList})`);
