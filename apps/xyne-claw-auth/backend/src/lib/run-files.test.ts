import { describe, expect, it } from "vitest";
import { fileNameFor, runFiles, UploadBudget, withinLimits } from "./run-files.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("runFiles", () => {
  it("keeps images and videos for claw and turns everything else into named text files", async () => {
    const attachments = [
      { fileName: "shot.png", mimeType: "image/png", data: "AAAA" },
      { fileName: "notes.md", mimeType: "text/markdown", data: b64("# hi") },
      { fileName: "clip.mp4", mimeType: "video/mp4", data: "AAAA" },
      { fileName: "logo.svg", mimeType: "image/svg+xml", data: b64("<svg/>") },
    ];
    const { files, forClaw } = await runFiles(attachments, [{ path: ".context/tickets/PROJ-1.md", content: "ticket" }], () => {});
    expect(forClaw.map((a) => a.fileName)).toEqual(["shot.png", "clip.mp4"]);
    expect(files).toEqual([
      { name: "tickets-PROJ-1.md", text: "ticket" },
      { name: "notes.md", text: "# hi" },
      { name: "logo.svg", text: "<svg/>" },
    ]);
  });

  it("names a file the way the data plane accepts it", () => {
    expect(fileNameFor(".context/Juspay ecomm (Q3).xlsx.md")).toBe("Juspay_ecomm__Q3_.xlsx.md");
    expect(fileNameFor("../../.hidden")).toBe("hidden");
    expect(fileNameFor("")).toBe("attached");
  });
});

describe("UploadBudget", () => {
  const MB = 1024 * 1024;
  it("holds images not in storage to 35 MB, and everything to 250 MB", () => {
    const budget = new UploadBudget();
    expect(budget.add("image/png", 40 * MB)).toBe(false);
    expect(budget.add("image/png", 40 * MB, true)).toBe(true);
    expect(budget.add("image/png", 35 * MB)).toBe(true);
    expect(budget.add("application/pdf", 175 * MB)).toBe(true);
    expect(budget.add("application/pdf", 1)).toBe(false);
  });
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
