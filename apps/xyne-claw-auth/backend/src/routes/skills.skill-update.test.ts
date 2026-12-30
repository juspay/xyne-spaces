// Focused unit tests for resolveSkillUpdateRequest — the approve/decline
// orchestration behind the skill-update DM card. The pure diff/hash/authz logic
// lives in xyne-claw-shared (exhaustively covered there); here we mock the
// repositories + side-effect modules and assert the SECURITY-CRITICAL wiring:
//   • only the owner (or admin) can apply a change
//   • approve activates EXACTLY the reviewed version at the data plane on the
//     approver's device signature (the plane checks drift), via the atomic claim
//   • replays are idempotent
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAs } from "../acl/principal.js";

process.env["ENCRYPTION_KEY"] = "00".repeat(32);

const state = vi.hoisted(() => ({
  skill: null as any,
  request: null as any,
  isAdmin: false,
  claimCount: 1,
  updateCalls: [] as any[],
  claimCalls: [] as any[],
  revertCalls: [] as string[],
  created: [] as any[],
  ensureText: vi.fn(),
  activateText: vi.fn(async () => ({ id: "t", version: 9 })),
  rejectText: vi.fn(async () => {}),
}));

vi.mock("../config.js", () => ({ CONFIG: { encryptionKey: Buffer.from("00".repeat(32), "hex"), spacesAppUrl: "http://spaces", spacesInternalUrl: "http://spaces" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }), createTraceId: () => "trace" }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws-1") }));
vi.mock("../surfaces/spaces/client.js", () => ({ spacesAppFetch: vi.fn(async () => ({ channelId: "c" })), spacesBot: vi.fn(async () => ({})) }));
vi.mock("../crypto.js", () => ({ decrypt: vi.fn(() => "tok"), encrypt: vi.fn() }));
vi.mock("../lib/data-plane.js", async (original) => ({ ...(await original<object>()), ensureText: state.ensureText, activateText: state.activateText, rejectText: state.rejectText }));
vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: vi.fn(),
  getOrgId: vi.fn(() => "org1"),
  requireRequester: vi.fn(() => OTHER),
  getAgentEditAccess: vi.fn(async () => null),
  // state.isAdmin = admin of org1 only.
  isOrgAdmin: vi.fn(async (_userId: string, orgId: string | null | undefined) => state.isAdmin && orgId === "org1"),
  isRequestOrgAdmin: vi.fn(async () => state.isAdmin),
  requireOrgAdmin: vi.fn(),
  isAgentAdmin: vi.fn(async (_userId: string, orgId: string | null | undefined) => state.isAdmin && orgId === "org1"),
  isRequestAgentAdmin: vi.fn(async () => state.isAdmin),
  requireAgentAdmin: vi.fn(),
}));
vi.mock("../repositories/index.js", () => ({
  skillRepository: {
    findById: vi.fn(async () => state.skill),
    findBySlug: vi.fn(async () => state.skill),
    update: vi.fn(async (slug: string, orgId: string, data: any) => { state.updateCalls.push({ slug, orgId, data }); return { ...state.skill, ...data }; }),
  },
  agentRequestRepository: {
    findById: vi.fn(async () => state.request),
    claimPendingSkillUpdate: vi.fn(async (id: string, status: string, reviewerId: string) => { state.claimCalls.push({ id, status, reviewerId }); return { count: state.claimCount }; }),
    revertSkillUpdateToPending: vi.fn(async (id: string) => { state.revertCalls.push(id); return state.request; }),
    supersedeAndCreateSkillUpdate: vi.fn(async (data: any) => { state.created.push(data); return { request: { id: "req2" }, supersededCount: 0 }; }),
  },
  agentRepository: { findBySlug: vi.fn(async () => null) },
  userRepository: { findById: vi.fn(async () => ({ id: "u", name: "U", email: "u@x" })) },
}));

/** Asked for a skill everyone uses only; admin-passkey.routes.test.ts covers it. */
const requirePasskey = vi.fn(async () => {});
const OWNER = "owner-1";
const OTHER = "other-2";
const BASE = "# Skill\nold body\n";
const NEW = "# Skill\nnew body\n";

function makeSkill(over: Partial<any> = {}) {
  return { id: "sk1", slug: "my-skill", name: "My Skill", orgId: "org1", scope: "personal", ownerUserId: OWNER, promotedBy: null, content: BASE, ...over };
}
function makeRequest(over: Partial<any> = {}) {
  return {
    id: "req1", requestType: "skill_update", skillId: "sk1", skillSlug: "my-skill",
    requesterId: OTHER, status: "pending",
    proposedContent: "⟦text:t_0123456789abcdef01234567@9⟧",
    baseContentHash: "v:8",
    proposedContentHash: null,
    ...over,
  };
}

let resolveSkillUpdateRequest: typeof import("./skills.js")["resolveSkillUpdateRequest"];
let canProposerPostAsAgent: typeof import("./skills.js")["canProposerPostAsAgent"];

beforeEach(async () => {
  vi.clearAllMocks();
  state.skill = makeSkill();
  state.request = makeRequest();
  state.isAdmin = false;
  state.claimCount = 1;
  state.updateCalls = [];
  state.claimCalls = [];
  state.revertCalls = [];
  state.created = [];
  ({ resolveSkillUpdateRequest, canProposerPostAsAgent } = await import("./skills.js"));
});

describe("resolveSkillUpdateRequest", () => {
  // Only an agent admin decides a skill update.
  beforeEach(() => {
    state.isAdmin = true;
  });

  it("an admin's approve activates the reviewed version on their device and keeps the active marker", async () => {
    const r = await resolveSkillUpdateRequest("req1", OTHER, "approve", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: true, status: "approved" });
    expect(state.claimCalls[0]).toMatchObject({ id: "req1", status: "approved", reviewerId: OTHER });
    expect(state.activateText).toHaveBeenCalledWith({ orgId: "org1", userId: OTHER }, { id: "t_0123456789abcdef01234567", version: 9, base: 8, deviceSignature: "sig" });
    expect(state.updateCalls[0].data.content).toBe("⟦text:t_0123456789abcdef01234567⟧");
    expect(state.revertCalls).toHaveLength(0);
  });

  it("a card click without a device signature is sent to Claw on the web, and nothing is claimed", async () => {
    const r = await resolveSkillUpdateRequest("req1", OWNER, "approve", undefined, requirePasskey);
    expect(r).toMatchObject({ ok: false, code: 409 });
    expect(state.claimCalls).toHaveLength(0);
  });

  it("the skill's owner, not an admin, can neither approve nor decline: the skill keeps its version", async () => {
    state.isAdmin = false;
    for (const decision of ["approve", "reject"] as const) {
      expect(await resolveSkillUpdateRequest("req1", OWNER, decision, "sig", requirePasskey)).toMatchObject({ ok: false, code: 403 });
    }
    expect(state.updateCalls).toHaveLength(0);
    expect(state.claimCalls).toHaveLength(0);
  });

  it("an admin of another org cannot approve", async () => {
    state.skill = makeSkill({ orgId: "org2" });
    const r = await resolveSkillUpdateRequest("req1", OTHER, "approve", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: false, code: 403 });
    expect(state.updateCalls).toHaveLength(0);
  });

  it("global skill requires an admin approver", async () => {
    state.isAdmin = false;
    state.skill = makeSkill({ scope: "global", ownerUserId: OWNER });
    const nonAdmin = await resolveSkillUpdateRequest("req1", OWNER, "approve", "sig", requirePasskey);
    expect(nonAdmin).toMatchObject({ ok: false, code: 403 });
    state.isAdmin = true;
    const admin = await resolveSkillUpdateRequest("req1", OWNER, "approve", "sig", requirePasskey);
    expect(admin).toMatchObject({ ok: true, status: "approved" });
  });

  it("decline claims the row as rejected and never writes content", async () => {
    const r = await resolveSkillUpdateRequest("req1", OWNER, "reject", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: true, status: "rejected" });
    expect(state.claimCalls[0]).toMatchObject({ status: "rejected" });
    expect(state.updateCalls).toHaveLength(0);
  });

  it("is idempotent when the request was already resolved", async () => {
    state.request = makeRequest({ status: "approved" });
    const r = await resolveSkillUpdateRequest("req1", OWNER, "approve", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: true, status: "approved", alreadyResolved: true });
    expect(state.claimCalls).toHaveLength(0);
    expect(state.updateCalls).toHaveLength(0);
  });

  it("lost claim race (count=0) resolves as alreadyResolved, no write", async () => {
    state.claimCount = 0;
    state.request = makeRequest({ status: "pending" });
    // findById is called twice: initial + the alreadyResolved re-read. Make the
    // re-read report the winner's terminal state.
    const repo = await import("../repositories/index.js");
    (repo.agentRequestRepository.findById as any)
      .mockResolvedValueOnce(makeRequest({ status: "pending" }))
      .mockResolvedValueOnce(makeRequest({ status: "approved" }));
    const r = await resolveSkillUpdateRequest("req1", OWNER, "approve", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: true, alreadyResolved: true });
    expect(state.updateCalls).toHaveLength(0);
  });

  it("a refused activation or rejection reverts the claim", async () => {
    state.activateText.mockRejectedValueOnce(new Error("text-changed"));
    await expect(resolveSkillUpdateRequest("req1", OWNER, "approve", "sig", requirePasskey)).rejects.toThrow("text-changed");
    expect(state.updateCalls).toHaveLength(0);
    expect(state.revertCalls).toEqual(["req1"]);
    state.rejectText.mockRejectedValueOnce(new Error("signature-used"));
    await expect(resolveSkillUpdateRequest("req1", OWNER, "reject", "sig", requirePasskey)).rejects.toThrow("signature-used");
    expect(state.revertCalls).toEqual(["req1", "req1"]);
  });

  it("404 when request is missing or not a skill_update", async () => {
    state.request = null;
    const r = await resolveSkillUpdateRequest("nope", OWNER, "approve", "sig", requirePasskey);
    expect(r).toMatchObject({ ok: false, code: 404 });
  });
});

describe("canProposerPostAsAgent (R1: posting-agent identity is authorized, not body-trusted)", () => {
  it("allows the agent's owner to post as it", () => {
    expect(canProposerPostAsAgent({ canEdit: true, agent: { scope: "personal" } })).toBe(true);
  });
  it("allows a contributor (canEdit) to post as it", () => {
    // getAgentEditAccess sets canEdit for EDITOR/CONTRIBUTOR shares
    expect(canProposerPostAsAgent({ canEdit: true, agent: { scope: "global" } })).toBe(true);
  });
  it("allows any org member to post as a shared GLOBAL agent", () => {
    expect(canProposerPostAsAgent({ canEdit: false, agent: { scope: "global" } })).toBe(true);
  });
  it("REJECTS an unrelated personal agent the requester cannot edit (impersonation guard)", () => {
    expect(canProposerPostAsAgent({ canEdit: false, agent: { scope: "personal" } })).toBe(false);
  });
  it("REJECTS a null access (cross-org / unknown slug / not visible)", () => {
    expect(canProposerPostAsAgent(null)).toBe(false);
    expect(canProposerPostAsAgent(undefined)).toBe(false);
  });
});

describe("propose-update for a stored skill text (the runtime proposed at the data plane)", () => {
  const ID = "t_0123456789abcdef01234567";
  const MARKER = `⟦text:${ID}⟧`;
  const sealed = { proposal: `⟦text:${ID}@9⟧`, base: 8, diff: { added: 4, removed: 1 }, summary: "tidy" };

  async function propose(body: unknown): Promise<{ json?: any; error?: { status?: number; message?: string } }> {
    const { skillsInternalRouter } = await import("./skills.js");
    const route = (skillsInternalRouter as any).stack.find((l: any) => l.route?.path === "/:slug/propose-update").route;
    let json: any;
    const res = { json: (v: unknown) => ((json = v), res), status: () => res } as any;
    const error = await new Promise<any>((resolve) => {
      // The guard before it has set the run's principal.
      runAs({ kind: "run", userId: OTHER, ids: [OTHER], orgId: "org1", sessionId: "s1", agentSlug: "a1" }, () => route.stack.at(-1).handle({ params: { slug: "my-skill" }, body, headers: {} }, res, resolve));
      setTimeout(() => resolve(undefined), 50);
    });
    return { ...(json ? { json } : {}), ...(error ? { error } : {}) };
  }

  it("prepare imports a legacy body and answers with the text to propose against", async () => {
    state.ensureText.mockResolvedValue({ id: ID, version: 1 });
    expect((await propose({ prepare: true })).json).toEqual({ success: true, data: { text: ID } });
    expect(state.ensureText).toHaveBeenCalledWith("skill-body", { orgId: "org1", skillId: "sk1" });
    expect(state.created).toHaveLength(0);
  });

  it("stores the version's marker and base, no text and no content hash", async () => {
    state.skill = makeSkill({ content: MARKER });
    expect((await propose(sealed)).json).toMatchObject({ success: true, data: { requestId: "req2" } });
    expect(state.created[0]).toMatchObject({ proposedContent: sealed.proposal, baseContentHash: "v:8", proposedContentHash: null, requestNote: null });
  });

  it.each([
    ["another text's version", { ...sealed, proposal: "⟦text:t_ffffffffffffffffffffffff@9⟧" }, MARKER, 400],
    ["an active marker, not a version", { ...sealed, proposal: MARKER }, MARKER, 400],
    ["plain text as the proposal", { ...sealed, proposal: "new body" }, MARKER, 400],
    ["a base at or past the proposal", { ...sealed, base: 9 }, MARKER, 400],
    ["no line counts", { ...sealed, diff: { added: "4" } }, MARKER, 400],
    ["a skill still in plaintext", sealed, BASE, 409],
  ])("refuses %s", async (_what, body, content, status) => {
    state.skill = makeSkill({ content });
    expect((await propose(body)).error).toMatchObject({ status });
    expect(state.created).toHaveLength(0);
  });

  it("a text proposal is refused: proposals are made at the data plane", async () => {
    expect((await propose({ edits: [{ oldText: "old body", newText: "new body" }] })).error).toMatchObject({ status: 400 });
    expect(state.created).toHaveLength(0);
  });
});

