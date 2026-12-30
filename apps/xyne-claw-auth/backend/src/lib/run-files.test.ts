import { describe, expect, it, vi } from "vitest";

const getFileBuffer = vi.hoisted(() => vi.fn(async (path: string) => Buffer.from(path)));
vi.mock("../services/storageService.js", () => ({ gcsService: { getFileBuffer } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
const { fileNameFor, named, runFiles, UploadBudget, withinLimits } = await import("./run-files.js");

const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("runFiles", () => {
  it("keeps images and videos for claw and turns everything else into named text files", async () => {
    const attachments = [
      { fileName: "shot.png", mimeType: "image/png", data: "AAAA" },
      { fileName: "notes.md", mimeType: "text/markdown", data: b64("# hi") },
      { fileName: "clip.mp4", mimeType: "video/mp4", data: "AAAA" },
      { fileName: "logo.svg", mimeType: "image/svg+xml", data: b64("<svg/>") },
    ];
    const { files, forClaw } = await runFiles(attachments, [{ path: ".context/tickets/PROJ-1.md", content: "ticket" }], () => {}, "user-1");
    expect(forClaw.map((a) => a.fileName)).toEqual(["shot.png", "clip.mp4"]);
    expect(files).toEqual([
      { name: "tickets-PROJ-1.md", text: "ticket" },
      { name: "notes.md", text: "# hi" },
      { name: "logo.svg", text: "<svg/>" },
    ]);
  });

  it("reads a stored file only from the run attachments", async () => {
    const stored = (gcsRef: string) => ({ fileName: "a.md", mimeType: "text/markdown", gcsRef });
    const others = ["chat-attachments/u2/a2", "run-attachments/c1", "run-attachments/../c1", "run-attachments/c1/a/b"].map(stored);
    const { files } = await runFiles([stored("run-attachments/c1/a1"), ...others], [], () => {}, "user-1");
    expect(files.map((f) => f.text)).toEqual(["run-attachments/c1/a1"]);
    expect(getFileBuffer).toHaveBeenCalledTimes(1);
  });

  it("names a file the way the data plane accepts it", () => {
    expect(fileNameFor(".context/Juspay ecomm (Q3).xlsx.md")).toBe("Juspay_ecomm__Q3_.xlsx.md");
    expect(fileNameFor("../../.hidden")).toBe("hidden");
    expect(fileNameFor("")).toBe("attached");
  });
});

describe("named", () => {
  it("gives files that share a long name one each, within the data plane's length", () => {
    const names = named([1, 2, 3].map((n) => ({ name: fileNameFor(`${"x".repeat(250)}/${n}.md`), text: String(n) }))).map((f) => f.name);
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name).toMatch(/^x+(-\d)?\.md$/);
    expect(Math.max(...names.map((n) => n.length))).toBe(190);
  });

  it("keeps 400 files, the first saying which were left out, also when they pass the size limit", () => {
    const files = Array.from({ length: 600 }, (_, i) => ({ name: `f${i}.md`, text: "t" }));
    expect(named(files.slice(0, 400))).toEqual(files.slice(0, 400));
    const kept = named(files);
    expect(kept).toHaveLength(400);
    expect(kept[0]).toMatchObject({ name: "files-not-kept.md", text: expect.stringContaining("- f399.md\n") });
    expect(kept[0]!.text).toContain("- f599.md");
    const large = named(files.map((f, i) => (i < 10 ? { ...f, text: "x".repeat(2 * 1024 * 1024) } : f)));
    const cut = withinLimits(large);
    expect(cut.at(-1)!.text).toContain("Not kept");
    expect(cut[0]).toEqual(large[0]);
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
