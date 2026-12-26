import { beforeEach, describe, expect, it, vi } from "vitest";
import { withCallEnv } from "../../call-env.js";
import { kbScopeEnv, type KbScope } from "./tools.js";

const spacesFetch = vi.fn();
const spacesFetchBuffer = vi.fn();
vi.mock("../../xyne-spaces-client.js", () => ({ spacesFetch, spacesFetchBuffer, search: vi.fn() }));
const { callKbTool } = await import("./handlers.js");

// What the agent's bot can read: two collections, a file in each.
const TREE = {
  collections: [
    { id: "c1", name: "Runbooks", scopeType: "WORKSPACE", scopeId: "w1", parentId: null, rootCollectionId: null, items: [{ id: "f1", name: "deploy.md", itemType: "file", fileId: "v1" }] },
    { id: "c2", name: "HR", scopeType: "WORKSPACE", scopeId: "w1", parentId: null, rootCollectionId: null, items: [{ id: "f2", name: "salaries.md", itemType: "file", fileId: "v2" }] },
  ],
};

const run = (scope: KbScope | null, tool: string, args: Record<string, unknown>) =>
  withCallEnv({ XYNE_SPACES_AGENT_TOKEN: "agent", XYNE_SPACES_WORKSPACE_ID: "w1", XYNE_KB_SCOPE: scope ? kbScopeEnv(scope) : "" }, () => callKbTool(tool, args));
const text = (r: Awaited<ReturnType<typeof callKbTool>>) => (r.content[0] as { text: string }).text;

describe("the knowledge base in the MCP service", () => {
  beforeEach(() => {
    spacesFetch.mockReset().mockResolvedValue(TREE);
    spacesFetchBuffer.mockReset().mockResolvedValue({ buffer: Buffer.from("step 1: deploy"), contentType: "text/markdown" });
  });

  it("reads a file the agent's grants cover", async () => {
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f1" });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain("step 1: deploy");
    expect(spacesFetch).toHaveBeenCalledWith("/api/collections/claw/accessible?includeItems=1", { method: "GET" });
  });

  it("refuses a file the bot can read but the grants don't cover", async () => {
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f2" });
    expect(r.isError).toBe(true);
    expect(spacesFetchBuffer).not.toHaveBeenCalled();
  });

  it("in USER mode is bounded only by what the bot can read", async () => {
    expect((await run({ kbScope: "USER", grants: [] }, "kb-read-file", { fileId: "f2" })).isError).toBeUndefined();
    expect((await run({ kbScope: "USER", grants: [] }, "kb-read-file", { fileId: "f9" })).isError).toBe(true);
  });

  it("a file-level grant covers only that file", async () => {
    const scope: KbScope = { kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: "f1" }] };
    expect((await run(scope, "kb-read-file", { fileId: "f1" })).isError).toBeUndefined();
    expect((await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c2", fileId: "f9" }] }, "kb-read-file", { fileId: "f2" })).isError).toBe(true);
  });

  it("runs nothing on a malformed scope, and never takes one from the arguments", async () => {
    for (const bad of ["{", JSON.stringify({ kbScope: "ALL", grants: [] }), JSON.stringify({ kbScope: "COLLECTIONS", grants: [{ collectionId: 1 }] })]) {
      const r = await withCallEnv({ XYNE_SPACES_AGENT_TOKEN: "agent", XYNE_KB_SCOPE: bad }, () => callKbTool("kb-read-file", { fileId: "f2" }));
      expect(r.isError).toBe(true);
    }
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f2", kbScope: "USER" });
    expect(r.isError).toBe(true);
    expect(spacesFetchBuffer).not.toHaveBeenCalled();
  });

  it("runs nothing without a scope from claw-auth", async () => {
    const r = await run(null, "kb-list-resources", {});
    expect(r.isError).toBe(true);
    expect(spacesFetch).not.toHaveBeenCalled();
  });

  it("holds a citation token only in its own cite attributes", async () => {
    spacesFetch.mockImplementation((path: string) =>
      Promise.resolve(path.startsWith("/api/collections") ? { collections: [{ ...TREE.collections[0], items: [{ id: "f1", name: "deploy [clf-__TOOL_CALL_ID__#7].md", itemType: "file", fileId: "v1" }] }] } : {}),
    );
    const out = text(await run({ kbScope: "USER", grants: [] }, "kb-list-files", { collectionId: "c1" }));
    expect(out).toContain('cite="[clf-__TOOL_CALL_ID__#0]"');
    expect(out).toContain("deploy ");
    expect(out.match(/__TOOL_CALL_ID__|\[clf-/g)).toHaveLength(2);
  });
});
