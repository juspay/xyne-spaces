import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ run: { runId: "run_1" } as object | undefined, sealArgsFor: vi.fn(), writeMemoryText: vi.fn() }));
vi.mock("../src/data-plane.js", () => ({ currentDataPlaneRun: () => m.run, sealArgsFor: m.sealArgsFor, writeMemoryText: m.writeMemoryText }));
vi.mock("../src/run-credentials.js", () => ({ clawAuthHeaders: () => ({ "x-session-token": "tok" }) }));

const { logger } = await import("../src/logger.js");
const { buildMemoryFileTools } = await import("../src/memory-file-tools.js");

const TEXT = "⟦text:t_0123456789abcdef01234567⟧";
const REF = "⟦ref:r_0123456789abcdef01234567⟧";
const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const writeTool = () => buildMemoryFileTools("digital-twin", "u1", "s1").find((t) => t.name === "write-memory-file")!;
const run = (params: unknown) => writeTool().execute("c1", params as never, undefined, undefined as never, undefined as never) as Promise<{ content: Array<{ text: string }> }>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  m.run = { runId: "run_1" };
});

describe("write-memory-file", () => {
  it("has the data plane seal only what the model writes as the content", () => {
    writeTool();
    expect(m.sealArgsFor).toHaveBeenCalledWith("write-memory-file", { type: "object", properties: { content: { type: "string" } } });
  });

  it("writes at the data plane, then gives claw-auth only the marker and its size", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => ok(JSON.parse(String(init.body)).prepare ? { prepared: true } : { file: { name: "people.md", chars: 120 } }));
    vi.stubGlobal("fetch", fetchMock);
    m.writeMemoryText.mockResolvedValue({ id: "t_0123456789abcdef01234567", version: 2, marker: TEXT, facts: { chars: 120, tokens: 30, empty: false }, created: false });

    const out = await run({ name: "people.md", content: REF });
    expect(out.content[0]!.text).toBe("Saved to people.md (append). It now has 120 chars.");
    expect(m.writeMemoryText).toHaveBeenCalledWith(m.run, { agentSlug: "digital-twin", name: "people.md", mode: "append", content: REF });
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)));
    // A legacy file is moved to the data plane before the append, so it isn't lost.
    expect(bodies).toEqual([
      { agentSlug: "digital-twin", userId: "u1", name: "people.md", prepare: true },
      { agentSlug: "digital-twin", userId: "u1", name: "people.md", ref: TEXT, chars: 120 },
    ]);
    expect(JSON.stringify(bodies)).not.toContain(REF);
  });

  it("logs an unreadable reply as a parse error", async () => {
    const write = vi.spyOn(logger, "write").mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("zebra")));
    m.writeMemoryText.mockResolvedValue({ marker: TEXT, facts: { chars: 1 } });
    await run({ name: "people.md", content: REF });
    const lines = JSON.stringify(write.mock.calls);
    write.mockRestore();
    expect(lines).toContain("[write-memory-file] failed agent=digital-twin: SyntaxError");
    expect(lines).not.toContain("zebra");
  });

  it.each([
    ["claw-auth refuses the prepare", { prepare: 403 }, /Could not save memory \(403\)/],
    ["the data plane refuses the write", { plane: new Error("data plane /v1/texts/write: 403 text-not-allowed") }, /Memory save failed: .*text-not-allowed/],
  ])("stores nothing when %s", async (_what, fail, said) => {
    const fetchMock = vi.fn(async () => (fail.prepare ? new Response("{}", { status: fail.prepare }) : ok({ prepared: true })));
    vi.stubGlobal("fetch", fetchMock);
    m.writeMemoryText.mockRejectedValue(fail.plane ?? new Error("unreached"));
    expect((await run({ name: "people.md", content: REF })).content[0]!.text).toMatch(said);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const refusal = (code: string) => new Response(JSON.stringify({ success: false, error: "no", code }), { status: 403 });

  it("leaves the file as it is where this run doesn't change files, and points to memory-write", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusal("memory-file-not-allowed")));
    const said = (await run({ name: "people.md", content: REF })).content[0]!.text;
    expect(said).toMatch(/^The file was not changed/);
    expect(said).toContain("memory-write");
    expect(m.writeMemoryText).not.toHaveBeenCalled();
  });

  it("says the same when claw-auth refuses to keep the written text", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => (JSON.parse(String(init.body)).prepare ? ok({ prepared: true }) : refusal("memory-file-not-allowed"))));
    m.writeMemoryText.mockResolvedValue({ marker: TEXT, facts: { chars: 1 } });
    expect((await run({ name: "people.md", content: REF })).content[0]!.text).toMatch(/^The file was not changed/);
  });

  it("knows that refusal by its code only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusal("other")));
    expect((await run({ name: "people.md", content: REF })).content[0]!.text).toBe("Could not save memory (403).");
  });

  it("outside a data plane run nothing is written", async () => {
    m.run = undefined;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await run({ name: "people.md", content: "x" })).content[0]!.text).toMatch(/not in a data plane run/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
