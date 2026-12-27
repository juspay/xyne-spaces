import { beforeEach, describe, expect, it, vi } from "vitest";

// These tests cover the tool logic against a stubbed fetch; safe-fetch has its own tests.
vi.mock("../safe-fetch.js", () => {
  const pass = (url: string, init?: RequestInit) => fetch(url, init);
  return { safeFetch: pass, configuredFetch: pass, connectionFetch: pass };
});

const mocks = vi.hoisted(() => ({
  getClawAttachment: vi.fn(),
  spacesFetchBuffer: vi.fn(),
  spacesFetch: vi.fn(),
  recordedHostOp: vi.fn((_op: string, run: () => Promise<unknown>) => run()),
  spacesNow: vi.fn(() => 1_000_000_000_000),
  search: vi.fn(),
  memorySearch: vi.fn(),
  appFetch: vi.fn(),
  ingestAttachments: vi.fn(),
}));

vi.mock("../xyne-spaces-client.js", async (original) => ({
  ...mocks,
  SpacesApiError: (await original<typeof import("../xyne-spaces-client.js")>()).SpacesApiError,
}));
vi.mock("../spaces-api/messages.js", () => ({ getClawAttachment: mocks.getClawAttachment }));
const { setMcpServersHost } = await import("./host.js");
setMcpServersHost({
  ingestAttachments: mocks.ingestAttachments,
});

process.env["ENCRYPTION_KEY"] ||= "00".repeat(32);

async function fetchAttachmentTool() {
  const mod = await import("./xyne-spaces-tools.js");
  const tool = mod.tools.find((t) => t.name === "spaces-fetch-attachment");
  if (!tool) throw new Error("spaces-fetch-attachment tool not found");
  return tool;
}

function mockMeta(overrides: Partial<{
  id: string;
  originalFilename: string;
  mimetype: string;
  size: number;
}> = {}) {
  mocks.getClawAttachment.mockResolvedValueOnce({
    id: overrides.id ?? "att-1",
    originalFilename: overrides.originalFilename ?? "Lotuspay Webappsec final report.pdf",
    mimetype: overrides.mimetype ?? "application/pdf",
    size: overrides.size ?? 11 * 1024 * 1024,
    createdAt: "2026-08-06T10:00:00.000Z",
    uploadedByUserId: "user-1",
    entityType: "CHAT",
    entityId: "msg-1",
    conversationId: "conv-1",
  });
}

describe("spaces-fetch-attachment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it("converts a large PDF to markdown instead of returning base64 through MCP", async () => {
    mockMeta();
    mocks.spacesFetch.mockResolvedValueOnce({
      url: "https://storage.local/signed-report-url",
      filename: "Lotuspay Webappsec final report.pdf",
      mimeType: "application/pdf",
      size: 11 * 1024 * 1024,
      expiresInMinutes: 10,
    });
    mocks.ingestAttachments.mockResolvedValueOnce({
      success: true,
      files: [{
        path: "Lotuspay Webappsec final report.pdf.md",
        content: "# Extracted report\n\nFindings summary",
      }],
    });

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toContain("extracted it to markdown");
    expect(text).toContain("Findings summary");
    expect(text).not.toContain("[SPACES_ATTACHMENT:");
    expect(mocks.spacesFetchBuffer).not.toHaveBeenCalled();
    expect(mocks.spacesFetch).toHaveBeenCalledWith("/api/attachments/att-1/signed-url");
    expect(mocks.recordedHostOp).toHaveBeenCalledWith("attachments-ingest", expect.any(Function));
    expect(mocks.ingestAttachments).toHaveBeenCalledWith([{
      fileName: "Lotuspay Webappsec final report.pdf",
      mimeType: "application/pdf",
      url: "https://storage.local/signed-report-url",
      size: 11 * 1024 * 1024,
    }]);
  });

  it("falls back to /download when the signed-url route is unavailable, ingesting via base64 data", async () => {
    // The prod bug: /signed-url is not deployed, so it 404s. The tool must not
    // give up — it fetches the bytes via the authenticated /download route and
    // hands claw base64 `data` instead of a `url`.
    mockMeta();
    mocks.spacesFetch.mockRejectedValueOnce(new Error("Spaces API 404: Not Found"));
    mocks.spacesFetchBuffer.mockResolvedValueOnce({
      buffer: Buffer.from("%PDF-1.7 fake bytes"),
      contentType: "application/pdf",
    });
    mocks.ingestAttachments.mockResolvedValueOnce({ success: true, files: [{ path: "report.md", content: "Findings summary" }] });

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toContain("via a direct download");
    expect(text).toContain("Findings summary");
    expect(mocks.spacesFetchBuffer).toHaveBeenCalledWith("/api/attachments/att-1/download");
    // claw receives base64 `data`, never a `url`, on the fallback path.
    const ingested = mocks.ingestAttachments.mock.calls[0]![0][0];
    expect(ingested.data).toBe(Buffer.from("%PDF-1.7 fake bytes").toString("base64"));
    expect(ingested.url).toBeUndefined();
  });

  it("returns unsupported-but-small file bytes inline via the /download fallback without a second fetch", async () => {
    mockMeta({ originalFilename: "capture.bin", mimetype: "application/octet-stream", size: 1024 });
    mocks.spacesFetch.mockRejectedValueOnce(new Error("Spaces API 404: Not Found"));
    mocks.spacesFetchBuffer.mockResolvedValueOnce({
      buffer: Buffer.from("raw-bytes"),
      contentType: "application/octet-stream",
    });

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toContain("[SPACES_ATTACHMENT:capture.bin:application/octet-stream]");
    expect(text).toContain(Buffer.from("raw-bytes").toString("base64"));
    // The bytes were already pulled for the fallback — do not fetch them again.
    expect(mocks.spacesFetchBuffer).toHaveBeenCalledTimes(1);
  });

  it("returns an honest not-found/no-access error when BOTH signed-url and /download fail", async () => {
    // /download runs the real attachment ACL, so a failure here is genuine —
    // the message must not claim a storage outage or suggest re-uploading.
    mockMeta();
    mocks.spacesFetch.mockRejectedValueOnce(new Error("Spaces API 404: Not Found"));
    mocks.spacesFetchBuffer.mockRejectedValueOnce(new Error("Spaces API 403: Forbidden"));

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBe(true);
    expect(text).toContain("neither the signed-url nor the direct-download route returned it");
    expect(text).toContain("does not have access");
    expect(text).not.toMatch(/storage backend|re-upload/i);
    expect(mocks.ingestAttachments).not.toHaveBeenCalled();
  });

  it("does not attempt the /download fallback for a file over the fallback size limit", async () => {
    mockMeta({ originalFilename: "huge.pdf", mimetype: "application/pdf", size: 80 * 1024 * 1024 });
    mocks.spacesFetch.mockRejectedValueOnce(new Error("Spaces API 404: Not Found"));

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBe(true);
    expect(text).toContain("direct-download limit");
    expect(mocks.spacesFetchBuffer).not.toHaveBeenCalled();
  });

  it("returns an actionable oversize error for unsupported large files", async () => {
    mockMeta({
      originalFilename: "packet-capture.bin",
      mimetype: "application/octet-stream",
      size: 8 * 1024 * 1024,
    });
    mocks.spacesFetch.mockResolvedValueOnce({
      url: "https://storage.local/signed-bin-url",
      filename: "packet-capture.bin",
      mimeType: "application/octet-stream",
      size: 8 * 1024 * 1024,
      expiresInMinutes: 10,
    });

    const tool = await fetchAttachmentTool();
    const result = await tool.handler({ attachmentId: "att-1" }, { userId: "u1", authMode: "user" });
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBe(true);
    expect(text).toContain("too large for the raw inline fallback");
    expect(text).toContain("Limit: 5.00 MB (5242880 bytes)");
    expect(text).toContain("text/PDF/DOCX/XLSX/PPTX/HTML/ZIP");
    expect(mocks.spacesFetchBuffer).not.toHaveBeenCalled();
    expect(mocks.ingestAttachments).not.toHaveBeenCalled();
  });
});

describe("spaces-sdlc-write-artifact", () => {
  const ctx = { userId: "u1", authMode: "user" as const };
  const tool = async () => (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === "spaces-sdlc-write-artifact")!;
  const call = (n: number) => [mocks.spacesFetch.mock.calls[n]![0], JSON.parse(mocks.spacesFetch.mock.calls[n]![1].body)];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spacesFetch.mockReset().mockResolvedValue({ id: "c1", title: "PRD", url: "/c1" });
  });

  it("creates with the title only and writes the content through the canvas route", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ artifact: { canvasId: "c1" } });
    const result = await (await tool()).handler(
      { action: "create", channelId: "ch", artifactTypeId: "f", trackId: "t", title: "PRD", markdown: "# PRD\n\nsecret" },
      ctx,
    );
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(mocks.spacesFetch.mock.calls[0]![1].body).markdown).toBe("# PRD\n");
    expect(call(1)).toEqual(["/api/canvas/claw/c1/write", { markdown: "# PRD\n\nsecret", sdlc: { artifact: true } }]);
  });

  const wikiPage = { action: "create", kind: "WIKI", channelId: "ch", repoId: "r", folderPath: "a", title: "T", markdown: "# T\n\nsecret" };

  it("creates a Wiki page with the title only and writes its content through the canvas route", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ page: { canvasId: "c9" } });
    const result = await (await tool()).handler(wikiPage, ctx);
    expect(result.isError).toBeFalsy();
    expect(call(0)).toEqual([
      "/api/sdlc/claw/wiki-pages",
      { channelId: "ch", repoId: "r", page: { action: "create", folderPath: "a", title: "T", markdown: "# T\n" } },
    ]);
    expect(call(1)).toEqual(["/api/canvas/claw/c9/write", { markdown: "# T\n\nsecret", sdlc: { wiki: { channelId: "ch", repoId: "r" } } }]);
  });

  it("names the Wiki page it created when writing the content fails", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ page: { canvasId: "c9" } }).mockRejectedValueOnce(new Error("nope"));
    const result = await (await tool()).handler(wikiPage, ctx);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/c9 was created.*Retry with action update/);
  });

  it("updates wiki content through the canvas route", async () => {
    await (await tool()).handler({ action: "update", kind: "WIKI", channelId: "ch", repoId: "r", canvasId: "c1", markdown: "secret" }, ctx);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
    expect(call(0)).toEqual(["/api/canvas/claw/c1/write", { markdown: "secret", sdlc: { wiki: { channelId: "ch", repoId: "r" } } }]);
  });

  it("changes one section, and reads again when the canvas changed meanwhile", async () => {
    const { SpacesApiError } = await import("../xyne-spaces-client.js");
    const doc = (rev: number, a: string) => ({ id: "c1", title: "PRD", url: "/c1", markdown: `# A\n\n${a}\n\n# B\n\nold`, rev });
    mocks.spacesFetch
      .mockResolvedValueOnce(doc(3, "one"))
      .mockRejectedValueOnce(new SpacesApiError(409, 'Spaces API 409: {"code":"CANVAS_REV_CONFLICT"}'))
      .mockResolvedValueOnce(doc(4, "two"));
    const result = await (await tool()).handler({ action: "replace_section", canvasId: "c1", heading: "B", markdown: "# B\n\nnew" }, ctx);
    expect(result.isError).toBeFalsy();
    expect(mocks.spacesFetch.mock.calls[2]![0]).toBe("/api/canvas/claw/c1/content?try=2");
    expect(call(3)).toEqual(["/api/canvas/claw/c1/write", { markdown: "# A\n\ntwo\n\n# B\n\nnew\n", baseRev: 4, sdlc: { artifact: true } }]);
  });

  const notKeyed = async () => {
    const { SpacesApiError } = await import("../xyne-spaces-client.js");
    return new SpacesApiError(409, 'Spaces API 409: {"code":"CANVAS_NOT_KEYED"}');
  };

  it("does not change a canvas that has no key", async () => {
    mocks.spacesFetch.mockRejectedValueOnce(await notKeyed());
    const result = await (await tool()).handler({ action: "update", canvasId: "c1", markdown: "text" }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("isn't encrypted yet");
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
    expect(call(0)[1]).toEqual({ markdown: "text", sdlc: { artifact: true } });
  });

  it.each([
    ["artifact", { action: "create", channelId: "ch", artifactTypeId: "f", trackId: "t", title: "PRD", markdown: "text" }, { artifact: { canvasId: "c1" } }],
    ["Wiki page", wikiPage, { page: { canvasId: "c1" } }],
  ])("says a new %s has no text when it got no key", async (_what, args, created) => {
    mocks.spacesFetch.mockResolvedValueOnce(created).mockRejectedValueOnce(await notKeyed());
    const result = await (await tool()).handler(args, ctx);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/c1 was created, but its text was not saved.*Don't retry/);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(2);
  });
});

describe("personal canvases", () => {
  const ctx = { userId: "u1", authMode: "user" as const };
  const run = async (name: string, args: Record<string, unknown>) => (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === name)!.handler(args, ctx);
  const sent = () => mocks.spacesFetch.mock.calls.map(([path, init]) => [path, JSON.parse(init.body)]);
  const refused = async (body: string) => new (await import("../xyne-spaces-client.js")).SpacesApiError(409, `Spaces API 409: ${body}`);
  const made = { id: "c1", viewAccessId: "c1", title: "T", url: "/c1", visibility: "PRIVATE" };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spacesFetch.mockReset();
  });

  it("creates a canvas by its title and writes the text through the write route", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(made).mockResolvedValueOnce(made);
    const result = await run("spaces-create-canvas", { title: "T", markdown: "body text" });
    expect(result.isError).toBeFalsy();
    expect(sent()).toEqual([
      ["/api/canvas/claw/create", { title: "T", visibility: "PRIVATE" }],
      ["/api/canvas/claw/c1/write", { markdown: "body text" }],
    ]);
  });

  it("says a new canvas has no text when it got no key", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(made).mockRejectedValueOnce(await refused('{"code":"CANVAS_NOT_KEYED"}'));
    const result = await run("spaces-create-canvas", { title: "T", markdown: "body text" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/Canvas c1 was created, but its text was not saved/);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(2);
  });

  it("names the canvas it created when writing the text fails", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(made).mockRejectedValueOnce(new Error("nope"));
    const result = await run("spaces-create-canvas", { title: "T", markdown: "body text" });
    expect(result.content[0]!.text).toMatch(/Canvas c1 was created.*nope.*spaces-edit-canvas/);
  });

  it("does not change a canvas that has no key", async () => {
    mocks.spacesFetch.mockRejectedValueOnce(await refused('{"code":"CANVAS_NOT_KEYED"}'));
    const result = await run("spaces-edit-canvas", { viewAccessId: "c1", content: "new text" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("I can make a new canvas with this text");
    expect(sent()).toEqual([["/api/canvas/claw/c1/write", { markdown: "new text" }]]);
  });
});

describe("SDLC artifact, Wiki and pull request tools", () => {
  const ctx = { userId: "u1", authMode: "user" as const };
  // What the run's SDLC context binds on every tool.
  const bound = { workspaceId: "w1", actorUserId: "u1" };
  const run = async (name: string, args: Record<string, unknown>) =>
    (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === name)!.handler({ ...bound, ...args }, ctx);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spacesFetch.mockReset().mockResolvedValue({ success: true, pullRequest: { url: "https://git.test/pr/7", number: 7 } });
  });

  const pr = { repoId: "r", title: "T", body: "B", head: "h", base: "main", draft: false };
  it.each([
    ["spaces-sdlc-list-artifacts", { channelId: "ch", trackId: "t" }, "/artifacts/list", { channelId: "ch", trackId: "t" }],
    ["spaces-sdlc-list-artifacts", { kind: "WIKI", channelId: "ch", repoId: "r" }, "/wiki-pages/list", { channelId: "ch", repoId: "r" }],
    ["spaces-sdlc-read-artifact", { canvasId: "c1", versionId: "v1" }, "/artifacts/read", { canvasId: "c1", versionId: "v1" }],
    ["spaces-sdlc-list-artifact-versions", { canvasId: "c1", limit: 5 }, "/artifacts/versions/list", { canvasId: "c1", limit: 5 }],
    [
      "spaces-sdlc-write-artifact",
      { action: "move", kind: "WIKI", channelId: "ch", canvasId: "c1", folderPath: "a/b" },
      "/wiki-pages",
      { channelId: "ch", page: { action: "move", canvasId: "c1", folderPath: "a/b" } },
    ],
    ["spaces-sdlc-archive-artifact", { canvasId: "c1", action: "archive" }, "/artifacts/archive", { canvasId: "c1", archived: true }],
    ["spaces-sdlc-write-artifact", { action: "move", canvasId: "c1", artifactTypeId: "f" }, "/artifacts/move", { canvasId: "c1", folderId: "f" }],
    ["spaces-sdlc-create-pull-request", pr, "/pull-requests", pr],
  ])("%s %j calls %s and names no user in the body", async (name, args, path, body) => {
    const result = await run(name, args);
    expect(result.isError).toBeFalsy();
    if (path === "/pull-requests") expect(result.content[0]!.text).toContain("https://git.test/pr/7");
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mocks.spacesFetch.mock.calls[0]!;
    expect(url).toBe(`/api/sdlc/claw${path}`);
    expect(Object.keys(init).sort()).toEqual(["body", "method"]);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it("reads an encrypted artifact's current text through the canvas route", async () => {
    mocks.spacesFetch
      .mockResolvedValueOnce({ success: true, artifact: { canvasId: "c1" }, markdown: null })
      .mockResolvedValueOnce({ id: "c1", title: "PRD", url: "/c1", markdown: "# PRD", rev: 1 });
    const result = await run("spaces-sdlc-read-artifact", { canvasId: "c1" });
    expect(mocks.spacesFetch.mock.calls[1]![0]).toBe("/api/canvas/claw/c1/content");
    expect(JSON.parse(result.content[0]!.text!).markdown).toBe("# PRD");
  });

  it("reads an encrypted artifact version's text through the canvas route", async () => {
    mocks.spacesFetch
      .mockResolvedValueOnce({ success: true, artifact: { canvasId: "c1" }, version: { versionId: "v1", markdown: null } })
      .mockResolvedValueOnce({ id: "c1", title: "PRD", url: "/c1", markdown: "# PRD", rev: 1 });
    const result = await run("spaces-sdlc-read-artifact", { canvasId: "c1", versionId: "v1" });
    expect(mocks.spacesFetch.mock.calls[1]![0]).toBe("/api/canvas/claw/c1/content?versionId=v1");
    expect(JSON.parse(result.content[0]!.text!).version.markdown).toBe("# PRD");
  });
});

describe("write tool facts and the call clock", () => {
  const ctx = { userId: "u1", authMode: "user" as const };
  const tool = async (name: string) => (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === name)!;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env["PUBLIC_SPACES_URL"] = "https://spaces.test";
  });

  it.each([
    [
      "spaces-create-ticket",
      { title: "Secret", description: "Secret body", projectId: "p", boardId: "b", channelId: "ch" },
      { id: "t1", xyneId: "PLAT-9", conversationId: "cv", title: "Secret", priority: "LOW", status: "OPEN" },
      { id: "t1", xyneId: "PLAT-9", url: "https://spaces.test/chat/dir/ch/cv", kind: "ticket" },
    ],
    [
      "spaces-create-canvas",
      { title: "Secret", markdown: "# Secret" },
      { id: "c1", viewAccessId: "v1", title: "Secret", url: "https://spaces.test/chat/canvas/v1", visibility: "PRIVATE" },
      { id: "v1", url: "https://spaces.test/chat/canvas/v1", kind: "canvas" },
    ],
  ])("%s returns only non-sealed facts", async (name, args, answer, facts) => {
    mocks.spacesFetch.mockResolvedValueOnce(answer);
    if (name === "spaces-create-canvas") mocks.spacesFetch.mockResolvedValueOnce({});
    const result = await (await tool(name)).handler(args, ctx);
    expect(result._meta?.["facts"]).toEqual(facts);
  });

  it("puts the call clock, not Date.now, into a request", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { runs: [] } });
    await (await tool("spaces-automation-runs")).handler({ automationId: "a1", sinceHours: 1 }, ctx);
    expect(mocks.spacesFetch.mock.calls[0]![0]).toContain(`from=${1_000_000_000_000 - 3_600_000}`);
  });
});

describe("spaces-emails", () => {
  it("leaves out the quoted mail and the tags", async () => {
    const mail = async (body: string) => {
      mocks.spacesFetch.mockImplementation(async (path: string) =>
        path.startsWith("/api/email/claw/") ? { emails: [{ id: "m1", type: "DEFAULT", subject: "s", from: "a@x.io", to: ["b@x.io"], createdAt: "2026-12-01T00:00:00Z", body }] } : {});
      const tool = (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === "spaces-emails")!;
      const text = (await tool.handler({ conversationId: "c1" }, { userId: "u1", authMode: "user" })).content[0]?.text ?? "";
      return /Body: (.*)/.exec(text)?.[1];
    };
    expect(await mail(`<p>new <b>text</b></p><div class="gmail_quote">old</div>`)).toBe("new text");
    expect(await mail(`new<div data-class=x class="gmail_quote">old</div>`)).toBe("new");
    expect(await mail(`new<blockquote class='a gmail_attr'>old</blockquote>`)).toBe("new");
    expect(await mail(`new<div class="other">kept</div>`)).toBe("new kept");
    const start = performance.now();
    await mail(`<div ${"class=".repeat(100_000)}`);
    await mail("<div".repeat(100_000));
    expect(performance.now() - start).toBeLessThan(3000);
    mocks.spacesFetch.mockReset();
  }, 60_000);
});

describe("Claw Vespa tools", () => {
  const ctx = { userId: "u1", authMode: "user" as const };
  const run = async (name: string, args: Record<string, unknown>, answer: unknown) => {
    mocks.spacesFetch.mockResolvedValueOnce(answer);
    const tool = (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === name)!;
    const result = await tool.handler(args, ctx);
    const [path, init, , opts] = mocks.spacesFetch.mock.calls[0]!;
    return { text: result.content.map((c: { text?: string }) => c.text ?? "").join("\n"), isError: result.isError, path, body: init?.body ? JSON.parse(init.body) : undefined, opts, result };
  };
  const user = (fields: Record<string, unknown>) => ({ relevance: 1, fields: { docType: "user", docId: "u9", ...fields } });
  const bucket = (...pairs: Array<[number, number]>) => pairs.map(([key, count]) => ({ key, count }));

  beforeEach(() => vi.clearAllMocks());

  it("vespa-search posts the typed body, renders hits and hides values that stayed sealed", async () => {
    const r = await run("spaces-vespa-search", { searchArea: "user", query: "ada", hits: "x", fields: ["name"] }, {
      success: true, totalCount: 2, truncated: true, yql: "select * from sources user where ...",
      hits: [user({ name: "Ada", email: "ada@x.io" }), user({ docId: "u8", name: "ENC:v1|k1|c2VjcmV0", email: "bob@x.io" })],
    });
    expect([r.path, r.opts, r.body]).toEqual(["/api/vespaSearch/claw/areas/search", { sessionFallback: false }, { searchArea: "user", query: "ada", hits: 20, offset: 0 }]);
    expect(r.text).toContain("Found 2 result(s)");
    expect(r.text).toContain("Ada");
    expect(r.text).toContain("left out by the answer size limit");
    expect(r.text).not.toContain("ENC:");
  });

  it("vespa-search renders a grouped answer and keeps the backend's refusal text", async () => {
    const g = await run("spaces-vespa-search", { searchArea: "user", groupBy: "scopeType", hits: 0 }, {
      success: true, hits: [], yql: "y", groups: [{ value: "PUBLIC", count: 3, hits: [user({ name: "Ada" })] }],
    });
    expect(g.text).toContain("--- PUBLIC (3) ---");
    mocks.spacesFetch.mockRejectedValueOnce(new Error('Spaces API 400: {"error":"Unknown searchArea \\"x\\"."}'));
    const tool = (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === "spaces-vespa-search")!;
    expect((await tool.handler({ searchArea: "x" }, ctx)).content[0]).toEqual({ type: "text", text: 'vespa-search error: Unknown searchArea "x".' });
  });

  it("corpus-scan computes totals and shares from the counts", async () => {
    const r = await run("spaces-corpus-scan", { searchArea: "message", terms: [" refund", "Refund"], bucket: "month" }, {
      success: true, area: "message", bucket: "month", scope: { after: "01/12/2024" }, autoBounded: true,
      terms: [{ index: 0, buckets: bucket([202412, 5], [202501, 10]) }], totals: bucket([202412, 50], [202501, 40]),
      yql: { term: "TERM-YQL", totals: "TOTALS-YQL" },
    });
    expect([r.path, r.body.terms]).toEqual(["/api/vespaSearch/claw/areas/corpus-scan", ["refund"]]);
    expect(r.text).toContain("auto-bounded to the last 24 months (after=01/12/2024)");
    expect(r.text).toContain("TERM-YQL");
    const json = JSON.parse(r.text.slice(r.text.indexOf("{\n")));
    expect(json).toMatchObject({ termTotals: { refund: 15 }, windowTotal: 90, shares: { refund: { 202412: "10.00%", 202501: "25.00%" } }, scope: { after: "01/12/2024" } });
    expect(r.result._meta?.["debug"]).toEqual({ payloads: [expect.objectContaining({ yql: "TERM-YQL" }), expect.objectContaining({ yql: "TOTALS-YQL" })] });
  });

  it("evidence-pack needs a topic, then dedupes rows, orders them oldest first and notes skipped cells", async () => {
    const tool = (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === "spaces-evidence-pack")!;
    expect((await tool.handler({ searchArea: "message", terms: ["a"], bucket: "year" }, ctx)).content[0]).toEqual({ type: "text", text: "evidence-pack error: evidence-pack: spec.topic is required — packs are per-topic artifacts." });
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
    const hit = (docId: string, ts: number) => ({ relevance: 0, fields: { docType: "message", docId, text: `body ${docId}`, channelId: "ch1", createdAt: ts } });
    const r = await run("spaces-evidence-pack", { searchArea: "message", topic: "T", terms: ["a", "b"], bucket: "year" }, {
      success: true, area: "message", timestampField: "createdAt", perBucket: 6,
      terms: [{ index: 0, buckets: bucket([2025, 2], [2024, 1]) }, { index: 1, buckets: bucket([2025, 1]) }],
      fetches: [{ index: 0, bucket: 2025, hits: [hit("m2", 1_750_000_000_000), hit("m1", 1_700_000_000_000)] }, { index: 1, bucket: 2025, hits: [hit("m2", 1_750_000_000_000)] }],
      skipped: [{ index: 0, bucket: 2024 }], yql: { census: "C", fetch: "F" },
    });
    const pack = JSON.parse(r.text.slice(r.text.indexOf("{\n")));
    expect(pack.pack.map((p: { docId: string }) => p.docId)).toEqual(["m1", "m2"]);
    expect(pack.pack[0]).toMatchObject({ date: "15/11/2023", channel: "ch1", term: "a", bucket: 2025 });
    expect(pack.coverage).toMatchObject({ bucketsFetched: 2, bucketsSkipped: 1 });
    expect(pack.coverage.note).toContain("oldest skipped bucket: 2024");
    expect(pack.termTotals).toEqual({ a: 3, b: 1 });
  });

  it("user-activity-context reports a missing profile and renders the weights otherwise", async () => {
    const miss = await run("spaces-user-activity-context", { userId: "u9" }, { success: true, profile: null });
    expect([miss.path, miss.isError, miss.text]).toEqual(["/api/vespaSearch/claw/activity-profile?userId=u9", true, "No Vespa activity profile found for userId u9."]);
    mocks.spacesFetch.mockReset();
    mocks.spacesFetch.mockImplementation(async (path: string) =>
      path.includes("activity-profile")
        ? { success: true, profile: { name: "ENC:v1|k|c2Vj", email: "ada@x.io", channelWeights: { "channel:c1": 0.5 }, userWeights: {}, channelTimestamps: { "channel:c1": 1_700_000_000_000 }, userTimestamps: {} } }
        : {},
    );
    const tool = (await import("./xyne-spaces-tools.js")).tools.find((t) => t.name === "spaces-user-activity-context")!;
    const text = (await tool.handler({ userId: "u9" }, ctx)).content.map((c: { text?: string }) => c.text ?? "").join("\n");
    expect(text).toContain("<ada@x.io>");
    expect(text).toContain("channelId: c1");
    expect(text).not.toContain("ENC:");
    mocks.spacesFetch.mockReset();
  });
});
