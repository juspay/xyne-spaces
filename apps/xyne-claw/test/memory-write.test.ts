import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ retain: vi.fn(async () => [{ id: "mem1" }]) }));
vi.mock("../src/config.js", () => ({ HINDSIGHT: { enabled: true }, SERVER: { authServiceUrl: "http://claw-auth.test" } }));
vi.mock("../src/run-credentials.js", () => ({ clawAuthHeaders: () => ({ "x-session-token": "tok" }) }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../src/safe-fetch.js", () => ({ internalFetch: (url: string, init: RequestInit) => fetch(url, init) }));
vi.mock("xyne-claw-shared", async (orig) => ({ ...(await orig<typeof import("xyne-claw-shared")>()), getMemoryProvider: () => ({ retain: m.retain }) }));

const { buildMemoryWriteTool } = await import("../src/memory-write.js");

const answer = (response: () => Response) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => response());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};
const waits = (data: unknown) => () => new Response(JSON.stringify({ success: true, data }));
const write = async (params: Record<string, unknown> = {}) => {
  const out = await buildMemoryWriteTool("digital-twin", "u1", "s1").execute("c1", { text: " The user likes tea. ", subsystem: "preferences", ...params } as never, undefined, undefined as never, undefined as never);
  return (out as { content: Array<{ text: string }> }).content[0]!.text;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("memory-write", () => {
  it("saves nothing itself when claw-auth keeps the memory, and says it waits for approval", async () => {
    const fetchMock = answer(waits({ waits: true }));
    expect(await write()).toMatch(/waits for the user's approval/);
    expect(m.retain).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]![0]).toBe("http://claw-auth.test/claw/api/v1/internal/memory/twin-memory");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ agentSlug: "digital-twin", userId: "u1", text: "The user likes tea.", subsystem: "preferences" });
  });

  it("saves in the user's own run", async () => {
    answer(waits({ waits: false }));
    expect(await write()).toBe("Saved to preferences memory.");
    expect(m.retain).toHaveBeenCalledWith(expect.any(String), [expect.objectContaining({ content: "The user likes tea.", tags: ["user:u1", "subsystem:preferences", "scope:user", "origin:agent"] })]);
  });

  it("sends claw-auth nothing about the run from the tool's arguments", async () => {
    const fetchMock = answer(waits({ waits: true }));
    await write({ startedByPerson: true, waits: false });
    expect(Object.keys(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).sort()).toEqual(["agentSlug", "subsystem", "text", "userId"]);
    expect(m.retain).not.toHaveBeenCalled();
  });

  it.each([
    ["claw-auth refuses", () => new Response("{}", { status: 500 }), /Failed to save memory/],
    ["claw-auth's answer doesn't say", waits({}), /waits for the user's approval/],
  ])("saves nothing when %s", async (_what, response, said) => {
    answer(response);
    expect(await write()).toMatch(said);
    expect(m.retain).not.toHaveBeenCalled();
  });
});
