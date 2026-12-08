import { test, expect, beforeAll, afterAll, vi } from "vitest";
// Saved results are kept at the data plane; here a stand-in keeps each stored text by its
// reference id and each saved name's reference, so the test can read back exactly what was saved.
const dataPlane = vi.hoisted(() => ({ inRun: true, saveFails: false, stored: new Map<string, string>(), files: new Map<string, string>() }));
vi.mock("../src/data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireRun: () => {
    if (!dataPlane.inRun) throw new Error("not in a data plane run");
    return {};
  },
  putTexts: async (_run: unknown, texts: string[]) =>
    texts.map((text) => {
      const ref = `r_${(dataPlane.stored.size + 1).toString(16).padStart(24, "0")}`;
      dataPlane.stored.set(ref, text);
      return { ref, marker: `⟦ref:${ref}⟧`, facts: { chars: text.length, tokens: Math.ceil(text.length / 4), empty: false } };
    }),
  saveFile: async (_run: unknown, ref: string, name: string) => {
    if (dataPlane.saveFails) throw new Error("data plane /v1/files/save: 503");
    dataPlane.files.set(name, ref);
  },
}));

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  promoteIfOversized,
  stripControlChars,
  lineifyForSpill,
  TOOL_RESULT_INLINE_CAP_BYTES,
  SPILL_MAX_LINE_CHARS,
} from "../src/tool-output.js";

const NUL = String.fromCharCode(0);

/** The text saved under `name`. */
const savedText = (name: string) => dataPlane.stored.get(dataPlane.files.get(name)!)!;
/** The names saved so far. */
const savedNames = () => [...dataPlane.files.keys()];

let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "tooltest-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

test("stripControlChars removes NUL + C0 controls but keeps tab/newline/cr", () => {
  const input = `a${NUL}bc\td\ne\rf`;
  expect(stripControlChars(input)).toBe("abc\td\ne\rf");
});

test("small output passes through unchanged (minus control bytes)", async () => {
  const out = await promoteIfOversized(dir, "custom", "grep", "hello world");
  expect(out).toBe("hello world");
});

test("oversized single-line output spills, is wrapped, and is byte-preserving", async () => {
  // A pathological single physical line (no newlines) far over the cap.
  const big = "X".repeat(TOOL_RESULT_INLINE_CAP_BYTES + 5000);
  const out = await promoteIfOversized(dir, "custom", "sandbox-run", big);
  // Inline result is a preview + path, NOT the full payload.
  expect(out.length).toBeLessThan(big.length);
  expect(out).toContain("full result saved as");
  expect(out).toContain("saved_result_read");
  expect(out).toContain("## Preview");
  // Saved once, by name, and the model got that name.
  const files = savedNames().filter((f) => f.includes("sandbox-run"));
  expect(files.length).toBe(1);
  expect(out).toContain(`"${files[0]}"`);
  const saved = savedText(files[0]!);
  // Now line-structured: >1 line and NO line exceeds the wrap width.
  const lines = saved.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(SPILL_MAX_LINE_CHARS);
  // Byte-preserving: removing the inserted newlines recovers the original.
  expect(saved.replace(/\n/g, "")).toBe(big);
});

test("NUL bytes are stripped before spill (jsonb-safe)", async () => {
  // Post-strip length must EXCEED the cap to trigger a spill: each "A\0" is 2
  // chars but collapses to 1 after NUL removal.
  const big = `A${NUL}`.repeat(TOOL_RESULT_INLINE_CAP_BYTES + 1000); // full of NULs
  const out = await promoteIfOversized(dir, "custom", "nul-tool", big);
  expect(out).not.toContain(NUL);
  const files = savedNames().filter((f) => f.includes("nul-tool"));
  const saved = savedText(files[0]!);
  expect(saved).not.toContain(NUL);
});

test("an oversized result outside a data-plane run is an error", async () => {
  dataPlane.inRun = false;
  try {
    await expect(promoteIfOversized(dir, "custom", "x", "Z".repeat(TOOL_RESULT_INLINE_CAP_BYTES + 1))).rejects.toThrow(/data plane/);
  } finally {
    dataPlane.inRun = true;
  }
});

test("a save the data plane refuses falls back to inline truncation (no throw)", async () => {
  const big = "Y".repeat(TOOL_RESULT_INLINE_CAP_BYTES + 1000);
  dataPlane.saveFails = true;
  try {
    const out = await promoteIfOversized(dir, "custom", "x", big);
    expect(out).toContain("full result could not be saved");
    expect(out).toContain("the tail was dropped");
  } finally {
    dataPlane.saveFails = false;
  }
});

// ── lineifyForSpill (F1) ──────────────────────────────────────────────────

test("lineify: short/already-multiline content is returned unchanged (idempotent)", () => {
  const already = "line one\nline two\nline three";
  expect(lineifyForSpill(already)).toBe(already);
  expect(lineifyForSpill("small")).toBe("small");
});

test("lineify: minified JSON array becomes JSON-Lines (one record per line)", () => {
  // Build a JSON array whose minified form is a single line well over the wrap width.
  const records = Array.from({ length: 2000 }, (_, i) => ({
    merchant_id: i % 2 === 0 ? "meesho" : "jiosaavn",
    bank: "HDFC Bank",
    idx: i,
  }));
  const minified = JSON.stringify(records);
  expect(minified.includes("\n")).toBe(false); // truly single-line input
  expect(minified.length).toBeGreaterThan(SPILL_MAX_LINE_CHARS);

  const lined = lineifyForSpill(minified);
  const lines = lined.split("\n");
  // One line per record.
  expect(lines.length).toBe(records.length);
  // Every line is independently valid JSON → the model can page + parse.
  const first = JSON.parse(lines[0]!);
  expect(first.merchant_id).toBe("meesho");
  // grep-by-dimension works: count meesho rows by line matching.
  const meeshoLines = lines.filter((l) => l.includes('"merchant_id":"meesho"'));
  expect(meeshoLines.length).toBe(1000);
  // No line exceeds the wrap width.
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(SPILL_MAX_LINE_CHARS);
});

test("lineify: minified JSON object becomes pretty-printed multi-line", () => {
  const obj: Record<string, number> = {};
  for (let i = 0; i < 1000; i++) obj[`key_${i}`] = i;
  const minified = JSON.stringify(obj);
  expect(minified.includes("\n")).toBe(false);
  expect(minified.length).toBeGreaterThan(SPILL_MAX_LINE_CHARS);

  const lined = lineifyForSpill(minified);
  expect(lined.split("\n").length).toBeGreaterThan(1);
  // Still the same data.
  expect(JSON.parse(lined)).toEqual(obj);
});

test("lineify: non-JSON long line is hard-wrapped, byte-preserving", () => {
  const oneLine = "Z".repeat(SPILL_MAX_LINE_CHARS * 3 + 17);
  const lined = lineifyForSpill(oneLine);
  const lines = lined.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(SPILL_MAX_LINE_CHARS);
  expect(lined.replace(/\n/g, "")).toBe(oneLine);
});

test("lineify: malformed JSON (bracket but unparseable) falls back to hard-wrap, never throws", () => {
  const broken = "[" + "q".repeat(SPILL_MAX_LINE_CHARS * 2); // starts with [ but not valid JSON
  const lined = lineifyForSpill(broken);
  const lines = lined.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(SPILL_MAX_LINE_CHARS);
  expect(lined.replace(/\n/g, "")).toBe(broken);
});

test("every tool gets the same large inline cap, prefixed or not", async () => {
  expect(TOOL_RESULT_INLINE_CAP_BYTES).toBe(128 * 1024);
  const content = "hit ".repeat(15_000);
  for (const name of ["Xyne_Spaces__spaces-vespa-search", "Xyne_Spaces__spaces-read-canvas", "Bitbucket__get_file_content", "sandbox-run"]) {
    expect(await promoteIfOversized(dir, "custom", name, content)).toBe(content);
  }
});

test("a result over the cap is saved to a file with a marked preview", async () => {
  const content = "row\n".repeat(40_000);
  const out = await promoteIfOversized(dir, "custom", "Bitbucket__get_file_content", content);
  expect(out).toContain("full result saved as");
  expect(out).toContain(`Only the first 16384 of ${content.length} chars are shown below. Do not answer from this preview alone`);
  expect(out).toContain("## Preview (first 16384 chars)");
});
