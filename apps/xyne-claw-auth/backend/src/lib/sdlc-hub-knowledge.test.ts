import { describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("./spaces-db.js", () => ({}));
const fetchHub = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("xyne-claw-shared/mcp/xyne-spaces-client", () => ({ spacesFetch: fetchHub }));
vi.mock("./service-assertion.js", () => ({
  serviceSigningConfigured: () => true,
  serviceAuthHeaders: () => ({ assertion: "service" }),
}));

const { hubRunSkillWhere, renderSdlcHubKnowledge, loadHubRunContext, linkSdlcHubSkill } = await import("./sdlc-repository-context.js");

describe("renderSdlcHubKnowledge", () => {
  it("gives pinned items in full and lists the other files by canvasId", () => {
    const text = renderSdlcHubKnowledge(
      {
        documents: [{ title: "System Overview", markdown: "Three services." }],
        files: [{ canvasId: "cnv_1", title: "Code Map" }],
        skills: [],
      },
      [{ name: "PR review", content: "Check migrations." }],
    );
    expect(text).toContain("## System Overview\n\nThree services.");
    expect(text).toContain("## Skill: PR review\n\nCheck migrations.");
    expect(text).toContain("- Code Map (canvasId cnv_1)");
    expect(text).not.toContain("Code Map\n\n");
  });

  it("lists at most 50 files and says how many are left out", () => {
    const files = Array.from({ length: 53 }, (_, index) => ({ canvasId: `cnv_${index}`, title: `File ${index}` }));
    const text = renderSdlcHubKnowledge({ documents: [], files, skills: [] }, []);
    expect(text).toContain("- File 49 (canvasId cnv_49)");
    expect(text).not.toContain("File 50");
    expect(text).toContain("3 more are not listed.");
  });

  it("adds nothing when the hub has no files and nothing pinned", () => {
    expect(renderSdlcHubKnowledge({ documents: [], files: [], skills: [{ skillId: "s", pinned: false }] }, [])).toBeUndefined();
  });
});

describe("hubRunSkillWhere", () => {
  it("keeps a run to enabled global skills of its org, so an unapproved one reaches no run", () => {
    expect(hubRunSkillWhere(["s1"], "org_1")).toEqual({
      id: { in: ["s1"] },
      orgId: "org_1",
      enabled: true,
      scope: "global",
    });
  });
});

describe("hub requests", () => {
  it("omits knowledge and linking when the run has no user token", async () => {
    fetchHub.mockClear();
    expect(await loadHubRunContext("hub", undefined, "org")).toEqual({ skills: [] });
    await linkSdlcHubSkill("hub", undefined, "skill");
    expect(fetchHub).not.toHaveBeenCalled();
  });

  it("sends the user token alongside the service assertion on both calls", async () => {
    fetchHub.mockClear();
    await loadHubRunContext("hub", "token", "org");
    await linkSdlcHubSkill("hub", "token", "skill");
    expect(fetchHub.mock.calls.map(([path, init, auth]) => ({
      body: JSON.parse(init.body),
      headers: auth.serviceSigner(init.method, path),
    }))).toEqual([
      { body: { channelId: "hub" }, headers: { assertion: "service", "x-xyne-claw-user-token": "token" } },
      { body: { channelId: "hub", skillId: "skill" }, headers: { assertion: "service", "x-xyne-claw-user-token": "token" } },
    ]);
  });
});
