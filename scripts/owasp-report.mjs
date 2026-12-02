#!/usr/bin/env node
// Turns a Semgrep JSON report (semgrep scan --json) into a Markdown summary.
// Used by the `owasp` job in .github/workflows/ci.yml.
//
//   node scripts/owasp-report.mjs security-reports/semgrep-owasp.json > owasp-report.md

import { readFileSync } from "node:fs";

const [, , reportPath] = process.argv;
if (!reportPath) {
  console.error("usage: node scripts/owasp-report.mjs <semgrep-report.json>");
  process.exit(2);
}

const report = JSON.parse(readFileSync(reportPath, "utf8"));
const findings = report.results ?? [];
const ruleName = (checkId) => checkId.split(".").at(-1);
const severityOrder = { ERROR: 0, WARNING: 1, INFO: 2 };
const escape = (text) => String(text).replace(/\|/g, "\\|");

const countBy = (keyOf) => {
  const counts = new Map();
  for (const finding of findings) {
    const key = keyOf(finding);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
};

const errors = findings.filter((f) => f.extra.severity === "ERROR").length;
const lines = [
  "## OWASP scan (Semgrep)",
  "",
  `Scanned ${report.paths?.scanned?.length ?? 0} files: **${findings.length} findings** ` +
    `(${errors} ERROR, ${findings.length - errors} WARNING).`,
  "",
  "Existing findings are listed for cleanup. Only ERROR findings a pull request adds fail the gate.",
  "",
];

if (findings.length > 0) {
  lines.push("### By rule", "", "| Severity | Rule | OWASP | Count |", "| --- | --- | --- | ---: |");
  const byRule = countBy((f) => `${f.extra.severity}\t${ruleName(f.check_id)}\t${f.extra.metadata?.owasp ?? ""}`);
  byRule.sort(([a], [b]) => severityOrder[a.split("\t")[0]] - severityOrder[b.split("\t")[0]]);
  for (const [key, count] of byRule) {
    const [severity, rule, owasp] = key.split("\t");
    lines.push(`| ${severity} | \`${rule}\` | ${escape(owasp)} | ${count} |`);
  }

  lines.push("", "### By area", "", "| Area | Count |", "| --- | ---: |");
  for (const [area, count] of countBy((f) => f.path.split("/").slice(0, 2).join("/"))) {
    lines.push(`| \`${area}\` | ${count} |`);
  }

  lines.push("", "<details><summary>All findings</summary>", "", "| Severity | Rule | Location |", "| --- | --- | --- |");
  const sorted = [...findings].sort(
    (a, b) =>
      severityOrder[a.extra.severity] - severityOrder[b.extra.severity] ||
      a.check_id.localeCompare(b.check_id) ||
      a.path.localeCompare(b.path) ||
      a.start.line - b.start.line,
  );
  for (const f of sorted) {
    lines.push(`| ${f.extra.severity} | \`${ruleName(f.check_id)}\` | \`${f.path}:${f.start.line}\` |`);
  }
  lines.push("", "</details>");
}

const parseIssues = report.errors?.length ?? 0;
if (parseIssues > 0) {
  lines.push("", `_${parseIssues} files were only partly parsed; code Semgrep could not parse was not checked._`);
}

console.log(lines.join("\n"));
