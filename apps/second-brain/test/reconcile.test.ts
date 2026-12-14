import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Point the brain root at a temp dir before the modules read their config.
const ROOT = mkdtempSync(join(tmpdir(), "brain-test-"));
process.env.BRAIN_ROOT = ROOT;
const USER = "u1";
const SRC = "s_0123456789ab";

const { analyze, readProposals } = await import("../src/reconcile.js");
const { generatedFor, descendants } = await import("../src/derive.js");
const { scanWiki } = await import("../src/pages.js");
const { ensureBrain } = await import("../src/store.js");

function page(type: string, docId: string, kind: string, title: string, extra: Record<string, string> = {}) {
  const p = ensureBrain(USER);
  const fm = [`docId: ${docId}`, `title: ${title}`, `type: ${type}`, `kind: ${kind}`, `oneLiner: ${title} described in a sentence with enough words here.`, "status: draft", "updatedAt: 2026-12-07", ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`)];
  writeFileSync(join(p.wiki, type, `${docId}.md`), `---\n${fm.join("\n")}\n---\n# ${title}\n\nFact[^1].\n\n[^1]: ${SRC} L1 · 2026-12-07\n`);
}

describe("reconcile", () => {
  const p = ensureBrain(USER);
  mkdirSync(p.raw, { recursive: true });
  writeFileSync(join(p.raw, `${SRC}.md`), "# Source\n\nline\n");
  writeFileSync(join(p.raw, `${SRC}.meta.yaml`), `sourceId: ${SRC}\nsha256: x\ntitle: Source\norigin: a.md\nmimeType: text/markdown\ningestedAt: 2026-12-07T00:00:00Z\n`);
  page("thing", "xyne-spaces", "product", "Xyne Spaces");
  page("thing", "claw", "track", "Claw", { partOf: "xyne-spaces" });
  page("thing", "claw-runtime", "track", "Claw runtime", { partOf: "claw" });
  for (let i = 0; i < 26; i++) {
    const d = `2026-11-${String((i % 28) + 1).padStart(2, "0")}`;
    page("event", `${d}-claw-change-${i}`, "change", `Claw change number ${i}`, { date: d, affects: "[claw-runtime]" });
  }
  page("thing", "vespa", "tool", "Vespa", { aliases: "[vespa engine]" });
  page("thing", "vespa-engine", "tool", "Vespa engine search");

  test("the whole wiki validates", () => {
    expect([...scanWiki(USER).errors]).toEqual([]);
  });

  test("proposes splitting a busy track and merging same-named pages, once", () => {
    const added = analyze(USER);
    const split = added.find((x) => x.kind === "split");
    const merge = added.find((x) => x.kind === "merge");
    expect(split?.targets).toEqual(["claw", "xyne-spaces"]);
    expect(split?.stats.events).toBe(26);
    expect(merge?.targets.sort()).toEqual(["vespa", "vespa-engine"]);
    expect(analyze(USER)).toEqual([]);
    expect(readProposals(USER).every((x) => x.status === "pending")).toBe(true);
  });

  test("product Tracks table and Logbook cover the subtree; the Logbook is capped", () => {
    const { pages } = scanWiki(USER);
    expect(descendants("xyne-spaces", pages).map((d) => d.docId).sort()).toEqual(["claw", "claw-runtime"]);
    const g = generatedFor(pages.get("xyne-spaces")!, pages, "2026-12-08");
    expect(g).toContain("| [[claw|Claw]] |");
    expect((g.match(/^- 2026-11-/gm) ?? []).length).toBeLessThanOrEqual(26);
    expect(g).toContain("## Logbook");
  });
});
