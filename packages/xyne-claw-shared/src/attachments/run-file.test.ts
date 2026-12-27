import { describe, expect, it } from "vitest";
import { fileNameFor, withinLimits } from "./run-file.js";

it("names a file the way the data plane accepts it", () => {
  expect(fileNameFor(".context/Juspay ecomm (Q3).xlsx.md")).toBe("Juspay_ecomm__Q3_.xlsx.md");
  expect(fileNameFor("../../.hidden")).toBe("hidden");
  expect(fileNameFor("")).toBe("attached");
});

describe("withinLimits", () => {
  it("cuts a file over 2 MB and keeps only a note for files past 10 MB in all", () => {
    const mb = (n: number) => "x".repeat(n * 1024 * 1024);
    const out = withinLimits([
      { name: "a.md", text: "small" },
      { name: "b.md", text: mb(3) },
      ...Array.from({ length: 5 }, (_, i) => ({ name: `c${i}.md`, text: mb(2) })),
    ]);
    expect(out[0]).toEqual({ name: "a.md", text: "small" });
    expect(out[1]!.text).toContain("[Truncated: this file is 3145728 bytes; only the first 2097152 are kept.]");
    expect(out.slice(2, 5).every((f) => f.text.length === 2 * 1024 * 1024)).toBe(true);
    expect(out[5]!.text).toContain("[Truncated");
    expect(out[6]!.text).toMatch(/^\[Not kept: the attachments passed the 10 MB limit/);
    const total = out.reduce((n, f) => n + Buffer.byteLength(f.text), 0);
    expect(total).toBeLessThan(11 * 1024 * 1024);
  });
});
