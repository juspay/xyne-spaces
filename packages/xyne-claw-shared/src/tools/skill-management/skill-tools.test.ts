import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSkillTool, updateSkillTool } from "./tools.js";

describe("createSkillTool definition", () => {
  it("is an approval-gated write tool", () => {
    expect(createSkillTool.slug).toBe("create-skill");
    expect(createSkillTool.source).toBe("custom:agent-tools");
    expect(createSkillTool.isWriteTool).toBe(true);
  });
  it("requires name, description and content", () => {
    expect(createSkillTool.inputSchema.required).toEqual(
      expect.arrayContaining(["name", "description", "content"]),
    );
  });
  it("never persists in its fallback execute body", async () => {
    const out = await createSkillTool.execute({ name: "X", description: "d", content: "c" });
    expect(out.toLowerCase()).toContain("approve");
  });
});

describe("updateSkillTool definition", () => {
  it("is a proposal (non-write) tool", () => {
    expect(updateSkillTool.slug).toBe("update-skill");
    expect(updateSkillTool.source).toBe("custom:agent-tools");
    expect(updateSkillTool.isWriteTool).toBeFalsy();
  });
  it("requires slug while accepting edits or content", () => {
    expect(updateSkillTool.inputSchema.required).toEqual(["slug"]);
  });
});

describe("updateSkillTool.execute validation", () => {
  const ctx = { config: {}, meta: { userId: "u1", agentSlug: "a1" } };

  it("errors when slug missing", async () => {
    const out = JSON.parse(await updateSkillTool.execute({ content: "x" }, ctx));
    expect(out.error).toMatch(/slug is required/i);
  });
  it("errors when both edits and content are empty", async () => {
    const out = JSON.parse(await updateSkillTool.execute({ slug: "s", content: "   " }, ctx));
    expect(out.error).toMatch(/edits.*or.*content/i);
  });
  it("errors when requesting user id absent from context", async () => {
    const out = JSON.parse(await updateSkillTool.execute({ slug: "s", content: "x" }, { config: {}, meta: {} }));
    expect(out.error).toMatch(/missing requesting user/i);
  });
});

describe("updateSkillTool.execute HTTP behavior", () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env["XYNE_CLAW_AUTH_URL"] = "http://auth.local:3003";
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...OLD };
  });

  it("errors clearly when the run has no service signer", async () => {
    const out = JSON.parse(await updateSkillTool.execute(
      { slug: "s", content: "x" },
      { config: {}, meta: { userId: "u1" } },
    ));
    expect(out.error).toMatch(/cannot authenticate/i);
  });

  it("posts to /internal/skills/:slug/propose-update signed as the runtime for the run's user and returns proposed", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { requestId: "req-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const out = JSON.parse(await updateSkillTool.execute(
      { slug: "My Skill", content: "new body", summary: "tidy up" },
      { config: {}, meta: { userId: "u1", agentSlug: "a1" }, serviceAuth: (method: string, url: string) => ({ "x-service-assertion": `sig:${method}:${url}`, "x-session-token": "run-tok" }) },
    ));

    expect(fetchMock).toHaveBeenCalledOnce();
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const url = call[0];
    const init = call[1];
    expect(String(url)).toBe("http://auth.local:3003/claw/api/v1/internal/skills/my-skill/propose-update");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-service-assertion"]).toBe("sig:POST:http://auth.local:3003/claw/api/v1/internal/skills/my-skill/propose-update");
    expect(headers["x-session-token"]).toBe("run-tok");
    expect(headers["x-s2s-key"]).toBeUndefined();
    expect(headers["x-user-id"]).toBeUndefined();
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ content: "new body", summary: "tidy up", agentSlug: "a1" });
    expect(out.status).toBe("proposed");
  });

  it("maps 404 to a clear not-found error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, error: "nope" }), { status: 404 })));
    const out = JSON.parse(await updateSkillTool.execute({ slug: "ghost", content: "x" }, { config: {}, meta: { userId: "u1" }, serviceAuth: () => ({}) }));
    expect(out.error).toMatch(/not found/i);
  });

  it("maps 409 to a no-op / identical error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, error: "identical" }), { status: 409 })));
    const out = JSON.parse(await updateSkillTool.execute({ slug: "s", content: "x" }, { config: {}, meta: { userId: "u1" }, serviceAuth: () => ({}) }));
    expect(out.error).toMatch(/identical/i);
  });

  describe("a stored skill text (in a data plane run)", () => {
    const REF = "⟦ref:r_0123456789abcdef01234567⟧";
    const auth = { serviceAuth: () => ({}) };
    const reply = (prepare: Response) => vi.fn(async (_url: string, init: RequestInit) =>
      JSON.parse(String(init.body)).prepare ? prepare : new Response(JSON.stringify({ success: true, data: { requestId: "req-1" } }), { status: 200 }));

    it("the change is made at the data plane; claw-auth gets the version's marker and line counts, not the edits", async () => {
      const fetchMock = reply(new Response(JSON.stringify({ success: true, data: { text: "t_0123456789abcdef01234567" } })));
      vi.stubGlobal("fetch", fetchMock);
      const proposeSkillText = vi.fn(async () => ({ versionMarker: "⟦text:t_0123456789abcdef01234567@9⟧", base: 8, diff: { added: 4, removed: 1 } }));
      const out = JSON.parse(await updateSkillTool.execute(
        { slug: "s", edits: [{ oldText: REF, newText: REF }], summary: "tidy" },
        { config: {}, meta: { userId: "u1", agentSlug: "a1" }, ...auth, proposeSkillText },
      ));
      expect(out.status).toBe("proposed");
      expect(proposeSkillText).toHaveBeenCalledWith("t_0123456789abcdef01234567", { edits: [{ oldText: REF, newText: REF }] }, "tidy");
      const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)));
      expect(bodies).toEqual([
        { prepare: true },
        { proposal: "⟦text:t_0123456789abcdef01234567@9⟧", base: 8, diff: { added: 4, removed: 1 }, agentSlug: "a1" },
      ]);
    });

    it.each([
      ["an unknown skill", new Response("{}", { status: 404 }), undefined, /not found/i],
      ["a skill with no text", new Response(JSON.stringify({ success: true, data: { text: null } })), undefined, /no body/],
      ["edits the data plane refuses", new Response(JSON.stringify({ success: true, data: { text: "t_0123456789abcdef01234567" } })), new Error("data plane /v1/texts/propose: 422 edits[0].oldText not found"), /not proposed: .*edits\[0\]/],
    ])("proposes nothing for %s", async (_what, prepare, refused, said) => {
      const fetchMock = reply(prepare);
      vi.stubGlobal("fetch", fetchMock);
      const proposeSkillText = vi.fn(async () => { if (refused) throw refused; return { versionMarker: "x", base: 1, diff: { added: 0, removed: 0 } }; });
      const out = JSON.parse(await updateSkillTool.execute({ slug: "s", content: REF }, { config: {}, meta: { userId: "u1" }, ...auth, proposeSkillText }));
      expect(out.error).toMatch(said);
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });
});
