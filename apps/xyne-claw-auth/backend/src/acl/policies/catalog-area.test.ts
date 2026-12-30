/**
 * The catalog area's policies (search evals, subagents, skills, people, connectors, shared
 * credentials, design systems, artifact apps, local harness devices). Each: user A owns the row,
 * user B is in the same org without rights, user C is in another org, an admin of A's org, a
 * second id of A's, and no principal.
 */
import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../principal.js";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }));

/** Equality, `{ in }` and a flattened compound unique key: enough for the policies' lookups. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (want && typeof want === "object" && !Array.isArray(want)) {
      const w = want as Row;
      if ("in" in w) return (w["in"] as unknown[]).includes(row[key]);
      return matches(row, w); // orgId_slug: { orgId, slug }
    }
    return row[key] === want;
  });
}

vi.mock("../../db.js", () => {
  const model = (name: string) => {
    const find = async (args: { where: Row; select?: Row }) => {
      const row = (db.tables[name] ?? []).find((r) => matches(r, args.where));
      if (!row) return null;
      const shares = (args.select?.["shares"] as { where?: Row } | undefined)?.where;
      return shares ? { ...row, shares: ((row["shares"] as Row[]) ?? []).filter((s) => matches(s, shares)) } : row;
    };
    return { findFirst: find, findUnique: find };
  };
  const names = ["searchEvalSheet", "searchEvalRun", "subagentDefinition", "xorReviewSample", "fastSubagentAlert", "skill",
    "agentRequest", "sharedProviderCredential", "agent", "mcpServer", "customConnector", "artifactApp", "artifactAppAgentRun",
    "localHarnessDevice"];
  return { prisma: Object.fromEntries(names.map((n) => [n, model(n)])) };
});

const admins = vi.hoisted(() => new Set<string>());
vi.mock("../../middleware/agent-acl.js", () => ({
  isOrgAdmin: vi.fn(async (userId: string, orgId: string) => admins.has(`${userId}|${orgId}`)),
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => admins.has(`${userId}|${orgId}`)),
  hasSearchEvalAccess: vi.fn(async (userId: string, orgId: string) => admins.has(`${userId}|${orgId}`) || userId === "evaluator"),
}));
vi.mock("../../repositories/index.js", () => ({
  designSystemRepository: {
    findById: vi.fn(async (id: string, orgId: string) => (db.tables["designSystem"] ?? []).find((r) => r["id"] === id && r["orgId"] === orgId) ?? null),
  },
}));
vi.mock("../../repositories/localHarnessRepository.js", () => ({
  localHarnessRepository: {
    findOwnedRun: vi.fn(async (runId: string, device: Row) =>
      (db.tables["localHarnessRun"] ?? []).find((r) => r["id"] === runId && r["deviceId"] === device["id"] && r["userId"] === device["userId"]) ?? null),
  },
}));
vi.mock("../../lib/users-jit.js", () => ({
  findUserByAnyId: vi.fn(async (id: string) => (db.tables["user"] ?? []).find((u) => u["id"] === id) ?? null),
}));
vi.mock("../../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async (userId: string) => (userId.endsWith("-c") ? "ws-2" : "ws-1")),
  isWorkspaceMember: vi.fn(async () => true),
  requestWorkspaceHint: vi.fn(() => undefined),
}));

const searchEval = await import("./search-eval.js");
const subagent = await import("./subagent.js");
const skill = await import("./skill.js");
const user = await import("./user.js");
const connector = await import("./connector.js");
const credential = await import("./provider-credential.js");
const agentAcl = await import("./agent.js");
const designSystem = await import("./design-system.js");
const artifactApp = await import("./artifact-app.js");
const harness = await import("./local-harness.js");

const person = (userId: string, orgId: string | undefined, ids: string[] = [userId]): Principal => ({ kind: "user", userId, ids, orgId });
const A = person("user-a", "org-1", ["user-a", "spaces-a"]);
const B = person("user-b", "org-1");
const C = person("user-c", "org-2");
const admin = person("admin-1", "org-1");
const noOrg = person("user-a", undefined, ["user-a"]);
const service: Principal = { kind: "service", name: "xyne-claw" };
const req = {} as Request;

beforeEach(() => {
  admins.clear();
  admins.add("admin-1|org-1");
  db.tables = {
    searchEvalSheet: [{ id: "sheet-1", orgId: "org-1" }],
    searchEvalRun: [{ id: "run-1", orgId: "org-1" }],
    subagentDefinition: [{ id: "sd-1", orgId: "org-1", name: "triage", createdByUserId: "user-a", shares: [{ userId: "user-e", role: "EDITOR" }] }],
    xorReviewSample: [{ id: "rs-1", orgId: "org-1", subagentName: "triage" }],
    fastSubagentAlert: [{ id: "al-1", orgId: "org-1" }],
    skill: [
      { orgId: "org-1", slug: "mine", scope: "personal", ownerUserId: "user-a" },
      { orgId: "org-1", slug: "shared", scope: "global", ownerUserId: "user-a" },
    ],
    agentRequest: [{ id: "req-1", orgId: "org-1", requestType: "skill_update" }],
    sharedProviderCredential: [{ id: "cred-1", orgId: "org-1" }],
    agent: [{ id: "agent-1", orgId: "org-1" }, { id: "agent-9", orgId: "org-2" }],
    mcpServer: [
      { id: "srv-github", type: "github", enabled: true, custom: null },
      { id: "srv-acme", type: "acme-crm", enabled: true, custom: { orgId: "org-1", status: "approved" } },
    ],
    customConnector: [{ mcpServerId: "srv-acme", orgId: "org-1", ownerUserId: "user-a" }],
    designSystem: [{ id: "ds-1", orgId: "org-1", createdBy: "user-a" }],
    artifactApp: [
      { id: "app-1", ownerUserId: "user-a", workspaceId: "ws-1", visibility: "PRIVATE" },
      { id: "app-2", ownerUserId: "user-a", workspaceId: "ws-1", visibility: "WORKSPACE" },
    ],
    artifactAppAgentRun: [{ id: "aar-1", userId: "user-a", orgId: "org-1" }],
    localHarnessDevice: [{ id: "dev-1", userId: "user-a" }],
    localHarnessRun: [{ id: "lhr-1", deviceId: "dev-1", userId: "user-a" }],
    user: [{ id: "user-a", orgId: "org-1" }, { id: "user-b", orgId: "org-1" }, { id: "user-c", orgId: "org-2" }],
  };
});

describe("search-eval policy", () => {
  it("opens an org's sheet and run only to people of that org with Search Eval access", async () => {
    const evaluator = person("evaluator", "org-1");
    expect(await searchEval.sheet(evaluator, "sheet-1")).toBe(true);
    expect(await searchEval.run(admin, "run-1")).toBe(true);
    for (const p of [B, C, noOrg, service]) {
      expect(await searchEval.sheet(p, "sheet-1")).toBe(false);
      expect(await searchEval.run(p, "run-1")).toBe(false);
    }
    // An admin of another org is refused too: the sheet isn't theirs.
    admins.add("user-c|org-2");
    expect(await searchEval.sheet(C, "sheet-1")).toBe(false);
  });
});

describe("subagent policy", () => {
  it("shows a custom subagent to its org and a built-in to anyone in an org", async () => {
    expect(await subagent.see(B, "triage")).toBe(true);
    expect(await subagent.see(C, "triage")).toBe(false);
    expect(await subagent.see(noOrg, "triage")).toBe(false);
  });

  it("lets the creator (any of their ids), an EDITOR or an agent admin edit", async () => {
    expect(await subagent.edit(A, "triage")).toBe(true);
    expect(await subagent.edit(person("spaces-a", "org-1", ["spaces-a", "user-a"]), "triage")).toBe(true);
    expect(await subagent.edit(person("user-e", "org-1"), "triage")).toBe(true);
    expect(await subagent.edit(admin, "triage")).toBe(true);
    expect(await subagent.edit(B, "triage")).toBe(false);
    expect(await subagent.edit(C, "triage")).toBe(false);
  });

  it("opens review samples to the subagent's editors and agent admins only", async () => {
    expect(await subagent.review(A, "rs-1")).toBe(true);
    expect(await subagent.review(admin, "rs-1")).toBe(true);
    expect(await subagent.review(B, "rs-1")).toBe(false);
    expect(await subagent.review(C, "rs-1")).toBe(false);
    expect(await subagent.reviewAll(A)).toBe(false);
    expect(await subagent.reviewAll(admin)).toBe(true);
  });

  it("finds an alert only in its org", async () => {
    expect(await subagent.alert(B, "al-1")).toBe(true);
    expect(await subagent.alert(C, "al-1")).toBe(false);
  });
});

describe("skill policy", () => {
  it("reads a personal skill only for its owner or an agent admin, a global one for the org", async () => {
    expect(await skill.read(A, "mine")).toBe(true);
    expect(await skill.read(admin, "mine")).toBe(true);
    expect(await skill.read(B, "mine")).toBe(false);
    expect(await skill.read(B, "shared")).toBe(true);
    expect(await skill.read(C, "shared")).toBe(false);
    expect(await skill.read(noOrg, "shared")).toBe(false);
  });

  it("reads for a run as the run's person", async () => {
    const runOfB: Principal = { kind: "run", userId: "user-b", ids: ["user-b"], orgId: "org-1", sessionId: "s", agentSlug: "x" };
    const runOfA: Principal = { ...runOfB, userId: "user-a", ids: ["user-a"] };
    expect(await skill.read(runOfB, "mine")).toBe(false);
    expect(await skill.read(runOfA, "mine")).toBe(true);
  });

  it("edits a personal one for its owner or an agent admin, a global one for an agent admin only", async () => {
    expect(await skill.edit(A, "mine")).toBe(true);
    expect(await skill.edit(admin, "mine")).toBe(true);
    // user-a owns "shared" too.
    expect([await skill.edit(A, "shared"), await skill.edit(B, "shared"), await skill.edit(admin, "shared")]).toEqual([false, false, true]);
  });

  it("owns for the owner only, and is made global or personal by an agent admin only", async () => {
    expect(await skill.own(admin, "mine")).toBe(false);
    expect(await skill.administer(admin, "mine")).toBe(true);
    expect(await skill.administer(A, "mine")).toBe(false);
  });

  it("finds a skill_update request only in its org", async () => {
    expect(await skill.updateRequest(B, "req-1")).toBe(true);
    expect(await skill.updateRequest(C, "req-1")).toBe(false);
  });
});

describe("user policy", () => {
  it("self is any of the person's ids; sameOrg is a person of their org", async () => {
    expect(user.self(A, "spaces-a")).toBe(true);
    expect(user.self(A, "user-b")).toBe(false);
    expect(user.self(service, "user-a")).toBe(false);
    expect(await user.sameOrg(A, "user-b")).toBe(true);
    expect(await user.sameOrg(A, "user-c")).toBe(false);
    expect(await user.sameOrg(noOrg, "user-a")).toBe(false);
  });
});

describe("connector policy", () => {
  it("sees built-ins and the org's own custom connectors", async () => {
    expect(await connector.visible(C, "github")).toBe(true);
    expect(await connector.visible(B, "acme-crm")).toBe(true);
    expect(await connector.visible(C, "acme-crm")).toBe(false);
  });

  it("lets the author or an org admin edit a custom connector, in its org only", async () => {
    expect(await connector.customOwn(A, "srv-acme")).toBe(true);
    expect(await connector.customOwn(admin, "srv-acme")).toBe(false);
    expect(await connector.customEdit(admin, "srv-acme")).toBe(true);
    expect(await connector.customEdit(B, "srv-acme")).toBe(false);
    admins.add("user-c|org-2");
    expect(await connector.customEdit(C, "srv-acme")).toBe(false);
    expect(await connector.custom(C, "srv-acme")).toBe(false);
  });
});

describe("provider-credential policy", () => {
  it("finds a shared credential and an agent by id in the person's org only", async () => {
    expect(await credential.shared(admin, "cred-1")).toBe(true);
    expect(await credential.shared(C, "cred-1")).toBe(false);
    expect(await agentAcl.orgAgent(admin, "agent-1")).toBe(true);
    expect(await agentAcl.orgAgent(admin, "agent-9")).toBe(false);
  });
});

describe("design-system policy", () => {
  it("is seen by the org, edited by its creator or an agent admin", async () => {
    expect(await designSystem.see(B, "ds-1")).toBe(true);
    expect(await designSystem.see(C, "ds-1")).toBe(false);
    expect(await designSystem.edit(A, "ds-1")).toBe(true);
    expect(await designSystem.edit(admin, "ds-1")).toBe(true);
    expect(await designSystem.edit(B, "ds-1")).toBe(false);
  });
});

describe("artifact-app policy", () => {
  it("owns for the owner; views a published app from its workspace only", async () => {
    expect(await artifactApp.own(A, "app-1")).toBe(true);
    expect(await artifactApp.own(B, "app-2")).toBe(false);
    expect(await artifactApp.view(B, "app-1", req)).toBe(false);
    expect(await artifactApp.view(B, "app-2", req)).toBe(true);
    expect(await artifactApp.view(C, "app-2", req)).toBe(false);
  });

  it("finds an app agent run only for the person who started it", async () => {
    expect(await artifactApp.ownRun(A, "aar-1")).toBe(true);
    expect(await artifactApp.ownRun(B, "aar-1")).toBe(false);
    expect(await artifactApp.ownRun(C, "aar-1")).toBe(false);
  });
});

describe("local-harness policy", () => {
  it("finds a device for the person who registered it, and a run only through its device", async () => {
    expect(await harness.device(A, "dev-1")).toBe(true);
    expect(await harness.device(B, "dev-1")).toBe(false);
    const withDevice = (device: Row) => ({ localHarnessDevice: device }) as unknown as Request;
    expect(await harness.deviceRun(A, "lhr-1", withDevice({ id: "dev-1", userId: "user-a" }))).toBe(true);
    expect(await harness.deviceRun(B, "lhr-1", withDevice({ id: "dev-2", userId: "user-b" }))).toBe(false);
    expect(await harness.deviceRun(B, "lhr-1", withDevice({ id: "dev-1", userId: "user-a" }))).toBe(false);
  });
});
