import { beforeEach, describe, expect, it, vi } from "vitest";

const findRun = vi.fn();
const findArtifacts = vi.fn();
const redisSet = vi.fn(async (..._args: unknown[]) => "OK");
const redisGet = vi.fn(async (): Promise<string | null> => null);
const redisMget = vi.fn(async (..._args: unknown[]): Promise<(string | null)[]> => []);
const redisRange = vi.fn(async (..._args: unknown[]): Promise<string[]> => []);
const pushed = vi.fn();
const trimmed = vi.fn();
const expired = vi.fn();
const transaction = {
  rpush: (...args: unknown[]) => (pushed(...args), transaction),
  ltrim: (...args: unknown[]) => (trimmed(...args), transaction),
  expire: (...args: unknown[]) => (expired(...args), transaction),
  exec: async () => [],
};
const signalArtifacts = vi.fn();
const recordConversationArtifact = vi.fn();

vi.mock("../db.js", () => ({
  prisma: {
    agentRun: { findUnique: findRun },
    conversationArtifact: { findMany: findArtifacts },
  },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({ set: redisSet, get: redisGet, mget: redisMget, lrange: redisRange, multi: () => transaction }),
  },
}));
vi.mock("./panel-signals.js", () => ({ signalArtifacts }));
vi.mock("./conversation-artifacts.js", () => ({
  recordConversationArtifact,
  normalizeExternalUrl: (url: string) => url,
  detectLinkProvider: () => "other",
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

const {
  controlThreadPanel,
  matchArtifactByTitle,
  openInThreadPanel,
  parsePanelCommand,
  parseThreadPreference,
  readPanelCommands,
  readThreadPreference,
  setThreadAgentThreadsPreference,
} = await import("./panel-focus.js");

const threadRun = { userId: "u1", triggerSource: "spaces", conversationId: "thread-1", orgId: "org-1" };

function preferenceWritten(): unknown {
  const [, value] = redisSet.mock.calls[0] as unknown as [string, string];
  return JSON.parse(value);
}

function focusWritten(): unknown {
  const [, value] = pushed.mock.calls[0] as unknown as [string, string];
  return JSON.parse(value);
}

function resetCommands(): void {
  findRun.mockReset();
  pushed.mockClear();
  trimmed.mockClear();
  expired.mockClear();
  signalArtifacts.mockClear();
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

describe("parsePanelCommand", () => {
  const saved = (value: object) => JSON.stringify({ id: "c1", at: 5, ownerId: "u1", ...value });

  it("reads each kind of saved command", () => {
    expect(parsePanelCommand(saved({ artifactId: "a" }))).toEqual({ artifactId: "a", id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ panel: true }))).toEqual({ panel: true, id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ browser: true }))).toEqual({ browser: true, id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ home: true }))).toEqual({ home: true, id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ newTab: true }))).toEqual({ newTab: true, id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ closePanel: true }))).toEqual({ closePanel: true, id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ section: "files" }))).toEqual({ section: "files", id: "c1", at: 5, ownerId: "u1" });
    expect(parsePanelCommand(saved({ closeTab: "" }))).toEqual({ closeTab: "", id: "c1", at: 5, ownerId: "u1" });
  });

  it("drops anything malformed", () => {
    expect(parsePanelCommand(null)).toBeNull();
    expect(parsePanelCommand("not json")).toBeNull();
    expect(parsePanelCommand(saved({ artifactId: "" }))).toBeNull();
    expect(parsePanelCommand(saved({ section: "settings" }))).toBeNull();
    expect(parsePanelCommand(saved({ browser: "yes" }))).toBeNull();
    expect(parsePanelCommand(JSON.stringify({ browser: true, at: 3 }))).toBeNull();
    expect(parsePanelCommand(JSON.stringify({ browser: true, id: "c1" }))).toBeNull();
    expect(parsePanelCommand(JSON.stringify({ browser: true, id: "c1", at: 3 }))).toBeNull();
  });

  it("reads the conversation's commands in order, skipping bad ones", async () => {
    redisRange.mockResolvedValueOnce([
      saved({ home: true }),
      "junk",
      JSON.stringify({ id: "c2", at: 6, ownerId: "u1", closePanel: true }),
    ]);
    expect(await readPanelCommands("thread-1", ["u1"])).toEqual([
      { home: true, id: "c1", at: 5 },
      { closePanel: true, id: "c2", at: 6 },
    ]);
    expect(redisRange).toHaveBeenCalledWith("claw:panel-commands:thread-1", 0, -1);
  });

  it("returns only the requester's own commands, matching any of their ids", async () => {
    redisRange.mockResolvedValueOnce([
      saved({ home: true }),
      JSON.stringify({ id: "c2", at: 6, ownerId: "someone-else", closePanel: true }),
      JSON.stringify({ id: "c3", at: 7, ownerId: "spaces-u1", browser: true }),
    ]);
    expect(await readPanelCommands("thread-1", ["u1", "spaces-u1"])).toEqual([
      { home: true, id: "c1", at: 5 },
      { browser: true, id: "c3", at: 7 },
    ]);
    redisRange.mockResolvedValueOnce([saved({ home: true })]);
    expect(await readPanelCommands("thread-1", ["someone-else"])).toEqual([]);
  });

  it("gives up on a Redis that does not answer, returning nothing", async () => {
    vi.useFakeTimers();
    try {
      redisRange.mockReturnValueOnce(new Promise(() => {}));
      redisMget.mockReturnValueOnce(new Promise(() => {}));
      const commands = readPanelCommands("thread-1", ["u1"]);
      const preference = readThreadPreference("thread-1", ["u1"]);
      await vi.advanceTimersByTimeAsync(500);
      expect(await commands).toEqual([]);
      expect(await preference).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns nothing when Redis fails", async () => {
    redisRange.mockRejectedValueOnce(new Error("redis down"));
    expect(await readPanelCommands("thread-1", ["u1"])).toEqual([]);
  });
});

describe("openInThreadPanel", () => {
  beforeEach(() => {
    resetCommands();
    findArtifacts.mockReset();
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
    expect(pushed.mock.calls[0]?.[0]).toBe("claw:panel-commands:thread-1");
    expect(focusWritten()).toMatchObject({ artifactId: "page-1", id: expect.any(String), at: expect.any(Number), ownerId: "u1" });
    expect(trimmed).toHaveBeenCalledWith("claw:panel-commands:thread-1", -20, -1);
    expect(expired).toHaveBeenCalledWith("claw:panel-commands:thread-1", 600);
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("focuses a file found by name", async () => {
    findRun.mockResolvedValue(threadRun);
    findArtifacts.mockResolvedValue([{ id: "file-1", title: "report.pdf" }]);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { file: "Report.pdf" } });

    expect(result.ok).toBe(true);
    expect(focusWritten()).toMatchObject({ artifactId: "file-1" });
  });

  it("focuses an empty browser tab", async () => {
    findRun.mockResolvedValue(threadRun);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { browser: true } });

    expect(result.ok).toBe(true);
    expect(focusWritten()).toMatchObject({ browser: true });
    expect(recordConversationArtifact).not.toHaveBeenCalled();
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("just opens the panel", async () => {
    findRun.mockResolvedValue(threadRun);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { panel: true } });

    expect(result.ok).toBe(true);
    expect(focusWritten()).toMatchObject({ panel: true });
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("opens the named link when the browser is also asked for", async () => {
    findRun.mockResolvedValue(threadRun);
    recordConversationArtifact.mockResolvedValue({ id: "page-1" });

    await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { browser: true, url: "https://example.com" } });

    expect(focusWritten()).toMatchObject({ artifactId: "page-1" });
  });

  it("lists what the conversation has when no file matches", async () => {
    findRun.mockResolvedValue(threadRun);
    findArtifacts.mockResolvedValue([{ id: "file-1", title: "report.pdf" }]);

    const result = await openInThreadPanel({ userId: "u1", sessionId: "run-1", args: { file: "slides" } });

    expect(result).toEqual({ ok: false, content: 'There is nothing named "slides" in this conversation. It has: report.pdf.' });
    expect(pushed).not.toHaveBeenCalled();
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

describe("parseThreadPreference", () => {
  it("reads a saved sidebar preference", () => {
    expect(parseThreadPreference(JSON.stringify({ showChannelAgentThreads: false, at: 2 }))).toEqual({
      showChannelAgentThreads: false,
      at: 2,
    });
  });

  it("drops anything malformed", () => {
    expect(parseThreadPreference(null)).toBeNull();
    expect(parseThreadPreference("[]")).toBeNull();
    expect(parseThreadPreference(JSON.stringify({ showChannelAgentThreads: "no", at: 2 }))).toBeNull();
    expect(parseThreadPreference(JSON.stringify({ showChannelAgentThreads: true }))).toBeNull();
  });

  it("reads only the requester's own preference, newest across their ids", async () => {
    redisMget.mockResolvedValueOnce([
      JSON.stringify({ showChannelAgentThreads: false, at: 2 }),
      JSON.stringify({ showChannelAgentThreads: true, at: 9 }),
    ]);
    expect(await readThreadPreference("thread-1", ["u1", "spaces-u1"])).toEqual({ showChannelAgentThreads: true, at: 9 });
    expect(redisMget).toHaveBeenCalledWith(["claw:thread-preference:thread-1:u1", "claw:thread-preference:thread-1:spaces-u1"]);
  });

  it("reads nothing without a requester", async () => {
    redisMget.mockClear();
    expect(await readThreadPreference("thread-1", [])).toBeNull();
    expect(redisMget).not.toHaveBeenCalled();
  });
});

describe("setThreadAgentThreadsPreference", () => {
  beforeEach(() => {
    findRun.mockReset();
    redisSet.mockClear();
    signalArtifacts.mockClear();
  });

  it("saves the request for the thread and signals it", async () => {
    findRun.mockResolvedValue(threadRun);

    const result = await setThreadAgentThreadsPreference({ userId: "u1", sessionId: "run-1", args: { show: false } });

    expect(result.ok).toBe(true);
    expect(result.content).toContain("Turned off");
    expect(redisSet.mock.calls[0]?.[0]).toBe("claw:thread-preference:thread-1:u1");
    expect(preferenceWritten()).toMatchObject({ showChannelAgentThreads: false });
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("needs a true or false", async () => {
    const result = await setThreadAgentThreadsPreference({ userId: "u1", sessionId: "run-1", args: { show: "yes" } });
    expect(result.ok).toBe(false);
    expect(findRun).not.toHaveBeenCalled();
  });

  it("refuses another user's run", async () => {
    findRun.mockResolvedValue({ ...threadRun, userId: "someone-else" });
    const result = await setThreadAgentThreadsPreference({ userId: "u1", sessionId: "run-1", args: { show: true } });
    expect(result.unavailable).toBe(true);
    expect(redisSet).not.toHaveBeenCalled();
  });
});

describe("controlThreadPanel", () => {
  beforeEach(resetCommands);

  const control = (args: Record<string, unknown>) => controlThreadPanel({ userId: "u1", sessionId: "run-1", args });

  it.each([
    [{ action: "home" }, { home: true }],
    [{ action: "new-tab" }, { newTab: true }],
    [{ action: "close-panel" }, { closePanel: true }],
    [{ action: "close-tab" }, { closeTab: "" }],
    [{ action: "close-tab", tab: " tasks.csv " }, { closeTab: "tasks.csv" }],
    [{ action: "section", section: "Files" }, { section: "files" }],
    [{ action: "section", section: "browser" }, { browser: true }],
  ])("sends %o to the thread's panel", async (args, command) => {
    findRun.mockResolvedValue(threadRun);

    const result = await control(args);

    expect(result.ok).toBe(true);
    expect(focusWritten()).toMatchObject(command);
    expect(signalArtifacts).toHaveBeenCalledWith("thread-1");
  });

  it("says which tab it closed", async () => {
    findRun.mockResolvedValue(threadRun);
    expect((await control({ action: "close-tab", tab: "tasks.csv" })).content).toContain('"tasks.csv"');
    expect((await control({ action: "close-tab" })).content).toContain("current tab");
  });

  it("refuses an unknown action or section before looking up the run", async () => {
    expect((await control({ action: "maximize" })).ok).toBe(false);
    expect((await control({ action: "section", section: "settings" })).content).toContain("section must be one of");
    expect(findRun).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
  });

  it("refuses another user's run and Xyne AI runs", async () => {
    findRun.mockResolvedValueOnce({ ...threadRun, userId: "someone-else" });
    expect((await control({ action: "close-panel" })).unavailable).toBe(true);
    findRun.mockResolvedValueOnce({ ...threadRun, triggerSource: "chat" });
    expect((await control({ action: "close-panel" })).unavailable).toBe(true);
    expect(pushed).not.toHaveBeenCalled();
  });
});
