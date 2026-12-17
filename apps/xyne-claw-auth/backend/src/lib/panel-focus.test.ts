import { beforeEach, describe, expect, it, vi } from "vitest";

const findRun = vi.fn();
const findArtifacts = vi.fn();
const redisSet = vi.fn(async (..._args: unknown[]) => "OK");
const redisGet = vi.fn(async (): Promise<string | null> => null);
const signalArtifacts = vi.fn();
const recordConversationArtifact = vi.fn();

vi.mock("../db.js", () => ({
  prisma: {
    agentRun: { findUnique: findRun },
    conversationArtifact: { findMany: findArtifacts },
  },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ set: redisSet, get: redisGet }) } }));
vi.mock("./panel-signals.js", () => ({ signalArtifacts }));
vi.mock("./conversation-artifacts.js", () => ({
  recordConversationArtifact,
  normalizeExternalUrl: (url: string) => url,
  detectLinkProvider: () => "other",
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

const { matchArtifactByTitle, openInThreadPanel, parsePanelFocus, readPanelFocus } = await import("./panel-focus.js");

const threadRun = { userId: "u1", triggerSource: "spaces", conversationId: "thread-1", orgId: "org-1" };

function focusWritten(): unknown {
  const [, value] = redisSet.mock.calls[0] as unknown as [string, string];
  return JSON.parse(value);
}

describe("matchArtifactByTitle", () => {
  const artifacts = [
    { id: "a", title: "artifact.json" },
    { id: "b", title: "Q4 Report.pdf" },
  ];

  it("prefers an exact name, ignoring case", () => {
    expect(matchArtifactByTitle(artifacts, "q4 report.pdf")?.id).toBe("b");
  });

  it("falls back to part of a name", () => {
    expect(matchArtifactByTitle(artifacts, "report")?.id).toBe("b");
  });

  it("finds nothing for an unknown or empty name", () => {
    expect(matchArtifactByTitle(artifacts, "slides")).toBeNull();
    expect(matchArtifactByTitle(artifacts, "  ")).toBeNull();
  });
});

describe("parsePanelFocus", () => {
  it("reads a saved focus", () => {
    expect(parsePanelFocus(JSON.stringify({ artifactId: "a", at: 5 }))).toEqual({ artifactId: "a", at: 5 });
  });

  it("drops anything malformed", () => {
    expect(parsePanelFocus(null)).toBeNull();
    expect(parsePanelFocus("not json")).toBeNull();
    expect(parsePanelFocus(JSON.stringify({ artifactId: "", at: 5 }))).toBeNull();
    expect(parsePanelFocus(JSON.stringify({ artifactId: "a", at: "soon" }))).toBeNull();
  });

  it("reads the conversation's focus from redis", async () => {
    redisGet.mockResolvedValueOnce(JSON.stringify({ artifactId: "a", at: 7 }));
    expect(await readPanelFocus("thread-1")).toEqual({ artifactId: "a", at: 7 });
  });
});

describe("openInThreadPanel", () => {
  beforeEach(() => {
    findRun.mockReset();
    findArtifacts.mockReset();
    redisSet.mockClear();
    signalArtifacts.mockClear();
    recordConversationArtifact.mockReset();
  });

  it("records a link as a page and focuses it", async () => {
    findRun.mockResolvedValue(threadRun);
    recordConversationArtifact.mockResolvedValue({ id: "page-1" });

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { url: "https://example.com" } });

    expect(result.ok).toBe(true);
    expect(recordConversationArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "thread-1", kind: "PAGE", refId: "https://example.com", title: "example.com" }),
    );
    expect(redisSet.mock.calls[0]?.[0]).toBe("claw:panel-focus:thread-1");
    expect(focusWritten()).toMatchObject({ artifactId: "page-1" });
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("focuses a file found by name", async () => {
    findRun.mockResolvedValue(threadRun);
    findArtifacts.mockResolvedValue([{ id: "file-1", title: "report.pdf" }]);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { file: "Report.pdf" } });

    expect(result.ok).toBe(true);
    expect(focusWritten()).toMatchObject({ artifactId: "file-1" });
  });

  it("lists what the conversation has when no file matches", async () => {
    findRun.mockResolvedValue(threadRun);
    findArtifacts.mockResolvedValue([{ id: "file-1", title: "report.pdf" }]);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { file: "slides" } });

    expect(result).toEqual({ ok: false, content: 'There is nothing named "slides" in this conversation. It has: report.pdf.' });
    expect(redisSet).not.toHaveBeenCalled();
  });

  it("leaves Xyne AI runs to open-url", async () => {
    findRun.mockResolvedValue({ ...threadRun, triggerSource: "chat" });

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { url: "https://example.com" } });

    expect(result.unavailable).toBe(true);
    expect(recordConversationArtifact).not.toHaveBeenCalled();
  });

  it("refuses another user's run", async () => {
    findRun.mockResolvedValue({ ...threadRun, userId: "someone-else" });

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { file: "report.pdf" } });

    expect(result.unavailable).toBe(true);
    expect(findArtifacts).not.toHaveBeenCalled();
  });

  it("refuses a call with no run", async () => {
    const result = await openInThreadPanel({ userId: "u1", sessionId: null, args: { file: "report.pdf" } });
    expect(result.unavailable).toBe(true);
    expect(findRun).not.toHaveBeenCalled();
  });

  it("rejects a link that is not http(s)", async () => {
    findRun.mockResolvedValue(threadRun);
    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { url: "ftp://example.com" } });
    expect(result).toEqual({ ok: false, content: "Error: url must be an absolute http(s) URL." });
  });

  it("asks for a link or a file", async () => {
    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: {} });
    expect(result.ok).toBe(false);
    expect(findRun).not.toHaveBeenCalled();
  });
});
