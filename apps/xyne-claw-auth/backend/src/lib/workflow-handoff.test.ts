import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const uploadRunAttachment = vi.fn(async (_scope: string, id: string, buffer: Buffer) => ({ gcsRef: `runs/${id}`, sizeBytes: buffer.length }) as { gcsRef: string; sizeBytes: number } | null);
const runAttachmentRefsEnabled = vi.fn(() => false);

vi.mock("../config.js", () => ({ CONFIG: { spacesInternalUrl: "http://spaces", attachmentDownloadTimeoutMs: 1000 } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("./run-attachment-store.js", () => ({ uploadRunAttachment, runAttachmentRefsEnabled }));

const { toRootAttachmentRefs, downloadRootAttachments, mergeHandoffAttachments, buildHandoffContext } = await import("./workflow-handoff.js");

const pdf = { attachmentId: "att-pdf", fileName: "Flipkart Galaxy APIs.pdf", mimeType: "application/pdf" };

describe("toRootAttachmentRefs", () => {
  it("keeps supported files and drops videos, unsupported types and entries without an id", () => {
    const refs = toRootAttachmentRefs([
      pdf,
      { attachmentId: "att-mov", fileName: "demo.mp4", mimeType: "video/mp4" },
      { attachmentId: "att-exe", fileName: "tool.exe", mimeType: "application/x-msdownload" },
      { fileName: "orphan.pdf", mimeType: "application/pdf" },
    ]);
    expect(refs).toEqual([pdf]);
    expect(toRootAttachmentRefs(undefined)).toEqual([]);
  });
});

describe("downloadRootAttachments", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    uploadRunAttachment.mockClear();
    runAttachmentRefsEnabled.mockReturnValue(false);
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const ok = (body: string | Buffer) => new Response(body);
  const miss = new Response("", { status: 404 });

  it("downloads through the apps route with the next agent's token and inlines the bytes", async () => {
    fetchMock.mockResolvedValueOnce(ok("%PDF"));
    const out = await downloadRootAttachments([pdf], { appToken: "app-tok", scopeId: "conv-1" });
    expect(out).toEqual({
      attachments: [{ fileName: pdf.fileName, mimeType: pdf.mimeType, data: Buffer.from("%PDF").toString("base64") }],
      failed: [],
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://spaces/api/apps/files/download/att-pdf");
    expect((fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers.Authorization).toBe("Bearer app-tok");
  });

  it("uses only the app route, parks bytes in run storage when enabled, and reports files it cannot fetch", async () => {
    runAttachmentRefsEnabled.mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(ok("%PDF")).mockResolvedValueOnce(miss);
    const out = await downloadRootAttachments([pdf, { attachmentId: "att-2", fileName: "spec.docx", mimeType: "application/msword" }], { appToken: "t", scopeId: "conv-1" });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["http://spaces/api/apps/files/download/att-pdf", "http://spaces/api/apps/files/download/att-2"]);
    expect(out.attachments).toEqual([{ fileName: pdf.fileName, mimeType: pdf.mimeType, gcsRef: "runs/att-pdf", sizeBytes: 4 }]);
    expect(out.failed).toEqual(["spec.docx"]);
  });

  it("names the files that don't fit in the run's body and carries the rest", async () => {
    const mb = (n: number) => Buffer.alloc(n * 1024 * 1024);
    fetchMock.mockResolvedValueOnce(ok(mb(20))).mockResolvedValueOnce(ok(mb(20))).mockResolvedValueOnce(ok(mb(10)));
    const refs = ["a", "b", "c"].map((id) => ({ attachmentId: id, fileName: `${id}.png`, mimeType: "image/png" }));
    const out = await downloadRootAttachments(refs, { appToken: "t", scopeId: "conv-1" });
    expect(out.attachments.map((a) => a.fileName)).toEqual(["a.png", "c.png"]);
    expect(out.failed).toEqual(["b.png"]);
  });

  it("counts an image that couldn't be stored as part of the body, and documents not at all", async () => {
    const mb = (n: number) => Buffer.alloc(n * 1024 * 1024);
    runAttachmentRefsEnabled.mockReturnValue(true);
    uploadRunAttachment.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    fetchMock.mockResolvedValueOnce(ok(mb(40))).mockResolvedValueOnce(ok(mb(40)));
    const out = await downloadRootAttachments([{ attachmentId: "a", fileName: "a.png", mimeType: "image/png" }, pdf], { appToken: "t", scopeId: "conv-1" });
    expect(out.attachments.map((a) => a.fileName)).toEqual([pdf.fileName]);
    expect(out.failed).toEqual(["a.png"]);
  });
});

describe("mergeHandoffAttachments", () => {
  it("carries the original files and lets the previous agent's newer file win on a name clash", () => {
    const merged = mergeHandoffAttachments(
      [{ fileName: "Flipkart Galaxy APIs.pdf", mimeType: "application/pdf", data: "a" }, { fileName: "ecofy.md", mimeType: "text/markdown", data: "old" }],
      [{ fileName: "ecofy.md", mimeType: "text/markdown", data: "new" }, { fileName: "ECOFY.json", mimeType: "application/json", data: "{}" }],
    );
    expect(merged.map((a) => [a.fileName, a.data])).toEqual([
      ["Flipkart Galaxy APIs.pdf", "a"],
      ["ecofy.md", "new"],
      ["ECOFY.json", "{}"],
    ]);
  });
});

describe("buildHandoffContext", () => {
  it("pins the original request and its files above the previous agent's output", () => {
    const text = buildHandoffContext({
      rootTask: "create a plan to integrate ECOFY",
      senderName: "Shashwat Shukla",
      rootFileNames: ["Flipkart Galaxy APIs.pdf"],
      failedFileNames: [],
      previousAgentSlug: "integration-planner",
      previousOutput: "plan approved",
    });
    expect(text).toBe(
      "--- Original request from Shashwat Shukla (start of this workflow) ---\ncreate a plan to integrate ECOFY\n\n" +
        "Files attached to the original request (included with this run): Flipkart Galaxy APIs.pdf\n\n" +
        '--- Final output from the previous agent ("integration-planner") ---\nplan approved',
    );
  });

  it("says which original files are missing and caps the previous output", () => {
    const text = buildHandoffContext({
      rootTask: undefined,
      senderName: undefined,
      rootFileNames: [],
      failedFileNames: ["spec.docx"],
      previousAgentSlug: "a",
      previousOutput: "x".repeat(9000),
    });
    expect(text).toContain("could not be downloaded for this run or are too large: spec.docx");
    expect(text).not.toContain("Original request");
    expect(text.endsWith("x".repeat(8000))).toBe(true);
    expect(text).not.toContain("x".repeat(8001));
  });
});
