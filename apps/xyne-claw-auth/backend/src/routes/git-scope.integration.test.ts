/**
 * The git-scope route on a real Express app with the real middlewares
 * (requireRuntime, requireSessionToken), real config, real session tokens and a
 * real Postgres for agents and users. Only Redis (the assertion replay set, kept
 * in memory with the same SET NX semantics), the Spaces directory lookup (user →
 * workspace) and the data plane's list of profile rows (every row is the vault's;
 * `vault` below stands in for it) are fakes.
 *
 * Needs a throwaway database with the schema pushed:
 *   GIT_SCOPE_TEST_DATABASE_URL=postgresql://user@127.0.0.1:PORT/db pnpm exec vitest run src/routes/git-scope.integration.test.ts
 * Skipped without it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync, randomUUID, sign as cryptoSign, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DB_URL = process.env["GIT_SCOPE_TEST_DATABASE_URL"];

const keys = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { generateKeyPairSync: gen } = require("node:crypto") as typeof import("node:crypto");
  const pair = () => gen("ec", { namedCurve: "prime256v1" });
  const runtime = pair();
  const pem = (k: import("node:crypto").KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" } as never).toString();
  process.env["ENCRYPTION_KEY"] = "11".repeat(32);
  if (process.env["GIT_SCOPE_TEST_DATABASE_URL"]) process.env["DATABASE_URL"] = process.env["GIT_SCOPE_TEST_DATABASE_URL"];
  process.env["CLAW_RUNTIME_PUBLIC_KEYS"] = JSON.stringify({ "runtime-1": pem(runtime.publicKey, "spki") });
  return { runtime };
});

const replay = vi.hoisted(() => new Set<string>());
/** The vault's profile rows, as the data plane lists them (sandbox-profiles/list). */
const vault = vi.hoisted(() => {
  type Row = { clawOrg: string; key: string; workspaceId: string | null; enabled: boolean; config: unknown };
  const rows = new Map<string, Row>();
  const keysIn = (where: { key: string | { in: string[] } }) => (typeof where.key === "string" ? [where.key] : where.key.in);
  return {
    rows,
    create: async ({ data }: { data: Row }) => void rows.set(data.key, { ...data }),
    update: async ({ where, data }: { where: { key: string }; data: Partial<Row> }) => void Object.assign(rows.get(where.key)!, data),
    deleteMany: async ({ where }: { where: { key: string | { in: string[] } } }) => void keysIn(where).forEach((key) => rows.delete(key)),
  };
});
vi.mock("../lib/data-plane.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  listSandboxProfiles: vi.fn(async () =>
    [...vault.rows.values()].map((row) => ({ ...row, generated: false, createdBy: null, updatedBy: null, createdAt: new Date(0), updatedAt: new Date(0) })),
  ),
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (key: string, _v: string, _ex: string, _ttl: number, nx: string) => {
        if (nx !== "NX") throw new Error("expected SET NX");
        if (replay.has(key)) return null;
        replay.add(key);
        return "OK";
      },
    }),
  },
}));
const workspaces = vi.hoisted(() => new Map<string, string>());
vi.mock("../lib/spaces-db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/spaces-db.js")>()),
  getWorkspaceIdForUser: async (userId: string) => workspaces.get(userId) ?? null,
}));

const BASE = "/claw/api/v1";
const NS = "xyne-apps";
const now = () => Math.floor(Date.now() / 1000);

function assertion(method: string, path: string, key: KeyObject = keys.runtime.privateKey): string {
  const t = now();
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "ES256", typ: "xyne-service+jwt", kid: "runtime-1" })}.${b64({ iss: "xyne-claw", aud: "xyne-claw-auth", htm: method, htu: path, iat: t, exp: t + 60, jti: randomUUID() })}`;
  return `${input}.${cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

describe.skipIf(!DB_URL)("POST /claw/api/v1/sessions/:sessionId/git-scope (real app, real middlewares)", () => {
  let server: Server;
  let baseUrl: string;
  let mint: typeof import("../lib/session-tokens.js").mintSessionToken;
  let prisma: typeof import("../db.js").prisma;
  let CONFIG: typeof import("../config.js").CONFIG;
  let builtInTemplate: string;
  const tag = randomUUID().slice(0, 8);
  const orgA = `org-a-${tag}`;
  const userA = `user-a-${tag}`;
  const userB = `user-b-${tag}`;
  const keyA = `ga-${tag}`;
  const keyAOff = `ga-off-${tag}`;
  const keyB = `gb-${tag}`;

  beforeAll(async () => {
    const express = (await import("express")).default;
    ({ mintSessionToken: mint } = await import("../lib/session-tokens.js"));
    ({ prisma } = await import("../db.js"));
    ({ CONFIG } = await import("../config.js"));
    const shared = await import("xyne-claw-shared");
    builtInTemplate = shared.DEFAULT_REPO_CONFIGS["xyne-spaces"]!.template;
    const { gitScopeRouter } = await import("./git-scope.js");

    await prisma.organization.create({ data: { id: orgA, name: `Org A ${tag}`, createdBy: "test" } });
    for (const id of [userA, userB]) {
      await prisma.user.create({ data: { id, email: `${id}@example.test`, name: id, orgId: orgA } });
    }
    const agent = (slug: string, config: object, isDefault = false) =>
      prisma.agent.create({ data: { slug, name: slug, systemPrompt: "x", orgId: orgA, config, isDefault } });
    await agent("free", {}, true);
    await agent("pinned", { sandboxRepo: keyA });
    const row = (key: string, workspaceId: string, repo: string, enabled = true) =>
      vault.create({
        data: {
          clawOrg: orgA,
          key,
          workspaceId,
          enabled,
          config: { slug: key, name: key, description: "", repoUrl: repo, defaultBranch: "main", workDir: "/workspace/r", template: "kata-workspace-template", steps: [] },
        },
      });
    await row(keyA, "ws-a", "https://github.com/acme/alpha.git");
    await row(keyAOff, "ws-a", "https://github.com/acme/off.git", false);
    await row(keyB, "ws-b", "https://github.com/acme/beta.git");
    workspaces.set(userA, "ws-a");
    workspaces.set(userB, "ws-b");

    const app = express();
    app.use(express.json());
    // Same mounts, same order as http/routes.ts.
    app.use(`${BASE}/sessions`, gitScopeRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prisma) {
      await vault.deleteMany({ where: { key: { in: [keyA, keyAOff, keyB, `sbx-git`] } } });
      await prisma.agent.deleteMany({ where: { orgId: orgA } });
      await prisma.user.deleteMany({ where: { orgId: orgA } });
      await prisma.organization.deleteMany({ where: { id: orgA } });
      await prisma.$disconnect();
    }
  });

  const body = (over: Record<string, unknown> = {}) => ({
    profile: keyA,
    claimName: `claim-${tag}`,
    namespace: NS,
    template: "kata-workspace-template",
    endTime: now() + 3600,
    ...over,
  });

  async function call(opts: {
    user?: string;
    agentSlug?: string;
    sessionId?: string;
    tokenSessionId?: string;
    body?: unknown;
    assertionHeader?: string | null;
    bearer?: string | null;
  } = {}) {
    const sessionId = opts.sessionId ?? `sess-${randomUUID()}`;
    const path = `${BASE}/sessions/${sessionId}/git-scope`;
    const token = mint({
      sessionId: opts.tokenSessionId ?? sessionId,
      userId: opts.user ?? userA,
      ...(opts.agentSlug ? { agentSlug: opts.agentSlug } : {}),
      ttlSeconds: 600,
    });
    const headers: Record<string, string> = { "content-type": "application/json" };
    const proof = opts.assertionHeader === undefined ? assertion("POST", path) : opts.assertionHeader;
    if (proof !== null) headers["x-service-assertion"] = proof;
    const bearer = opts.bearer === undefined ? token : opts.bearer;
    if (bearer !== null) headers["authorization"] = `Bearer ${bearer}`;
    const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(opts.body ?? body()) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  it("allows the run's own workspace profile: yes only, no list (the vault reads the repos itself); nothing signed", async () => {
    const res = await call({ body: body() });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ allowed: true });
  });

  it("a built-in from code: yes for any workspace, and no list", async () => {
    for (const user of [userA, userB]) {
      const res = await call({ user, body: body({ profile: "xyne-spaces", template: builtInTemplate }) });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ allowed: true });
    }
  });

  it("a built-in with a row in the vault, a workspace's or an ownerless one: still yes only, never a list", async () => {
    const config = { slug: "xyne-spaces", name: "x", description: "", repoUrl: "https://github.com/acme/alpha.git", defaultBranch: "main", workDir: "/w", template: builtInTemplate, steps: [] };
    await vault.create({ data: { clawOrg: orgA, key: "xyne-spaces", workspaceId: "ws-a", enabled: true, config } });
    try {
      expect(await call({ body: body({ profile: "xyne-spaces", template: builtInTemplate }) })).toEqual({ status: 200, json: { allowed: true } });
      // an ownerless row stands in for the built-in, so its repositories must cover what the template's disk holds
      const { DEFAULT_REPO_CONFIGS } = await import("xyne-claw-shared");
      await vault.update({ where: { key: "xyne-spaces" }, data: { workspaceId: null, config: { ...DEFAULT_REPO_CONFIGS["xyne-spaces"]!, name: "x" } } });
      expect(await call({ body: body({ profile: "xyne-spaces", template: builtInTemplate }) })).toEqual({ status: 200, json: { allowed: true } });
    } finally {
      await vault.deleteMany({ where: { key: "xyne-spaces" } });
    }
  });

  it("workspace isolation: a workspace-A run cannot get workspace B's profile, and B's run can", async () => {
    expect((await call({ body: body({ profile: keyB }) })).status).toBe(404);
    expect((await call({ user: userB, body: body({ profile: keyB }) })).status).toBe(200);
    expect((await call({ user: userB, body: body({ profile: keyA }) })).status).toBe(404);
  });

  it("built-in profiles are allowed for any workspace, with any template of the family", async () => {
    for (const user of [userA, userB]) {
      for (const template of [builtInTemplate, `${builtInTemplate}-c`]) {
        expect((await call({ user, body: body({ profile: "xyne-spaces", template }) })).status).toBe(200);
      }
    }
    expect((await call({ body: body({ profile: "xyne-spaces", template: "euler-workspace-template" }) })).status).toBe(400);
  });

  it("an agent's pin does not limit the answer; the workspace still does", async () => {
    expect((await call({ agentSlug: "pinned", body: body() })).status).toBe(200);
    expect((await call({ agentSlug: "pinned", body: body({ profile: "xyne-spaces", template: builtInTemplate }) })).status).toBe(200);
    // The token's user is in workspace B: workspace A's profile stays closed.
    expect((await call({ user: userB, agentSlug: "pinned", body: body() })).status).toBe(404);
  });

  it("refusals: disabled, unknown, sbx-git without a profile (404); bad input (400)", async () => {
    expect((await call({ body: body({ profile: keyAOff }) })).status).toBe(404);
    expect((await call({ body: body({ profile: "no-such-profile" }) })).status).toBe(404);
    expect((await call({ body: body({ profile: "sbx-git" }) })).status).toBe(404);
    expect((await call({ body: { ...body(), workspaceId: "ws-b" } })).status).toBe(400);
    expect((await call({ body: body({ claimName: "Bad_Name" }) })).status).toBe(400);
    // the claim's own end time, at most the longest a list may live (the vault's and the gateway's limit too)
    const { GIT_SCOPE_MAX_LIFETIME_SECONDS } = await import("xyne-claw-shared");
    expect((await call({ body: body({ endTime: now() + GIT_SCOPE_MAX_LIFETIME_SECONDS - 60 }) })).status).toBe(200);
    expect((await call({ body: body({ endTime: now() + GIT_SCOPE_MAX_LIFETIME_SECONDS + 60 }) })).status).toBe(400);
    expect((await call({ body: body({ template: "some-other-template" }) })).status).toBe(400);
  });

  it("a workspace's own row under the shared sandbox's key is never allowed as that sandbox's list", async () => {
    await vault.create({
      data: { clawOrg: orgA, key: "sbx-git", workspaceId: "ws-a", enabled: true, config: { slug: "sbx-git", name: "sbx", description: "", repoUrl: "https://github.com/acme/alpha.git", defaultBranch: "main", workDir: "/w", template: "kata-workspace-template", steps: [] } },
    });
    expect((await call({ body: body({ profile: "sbx-git" }) })).status).toBe(404);
    expect((await call({ user: userB, body: body({ profile: "sbx-git" }) })).status).toBe(404);
  });

  describe("the template rule reads its record from the table: the rows that have no workspace owner", () => {
    const teamTemplate = `team-${tag}-template`;
    const teamKey = `team-${tag}`;
    const mineKey = `mine-${tag}`;
    const lostKey = `lost-${tag}`;
    const config = (key: string, template: string, repos: string[]) => ({
      slug: key,
      name: key,
      description: "",
      repoUrl: repos[0],
      defaultBranch: "main",
      workDir: "/workspace/r",
      template,
      steps: [],
      ...(repos.length > 1 ? { auxRepos: repos.slice(1).map((url, i) => ({ name: `aux${i}`, url, defaultBranch: "main", workDir: `/workspace/a${i}` })) } : {}),
    });
    const TEAM_REPO = "https://github.com/acme/team-code.git";
    const MY_REPO = "https://github.com/acme/mine.git";

    beforeAll(async () => {
      // a profile with no workspace owner, switched OFF: it still says what is on its template's disk
      await vault.create({ data: { clawOrg: orgA, key: teamKey, workspaceId: null, enabled: false, config: config(teamKey, teamTemplate, [TEAM_REPO]) } });
      await vault.create({ data: { clawOrg: orgA, key: mineKey, workspaceId: "ws-a", enabled: true, config: config(mineKey, teamTemplate, [MY_REPO]) } });
      await vault.create({ data: { clawOrg: orgA, key: lostKey, workspaceId: "ws-a", enabled: true, config: config(lostKey, `nobody-${tag}-template`, [MY_REPO]) } });
    });
    afterAll(async () => {
      await vault.deleteMany({ where: { key: { in: [teamKey, mineKey, lostKey] } } });
    });

    it("a workspace profile on that template without the team's repo gets no list, and the repo is named", async () => {
      const res = await call({ body: body({ profile: mineKey, template: teamTemplate }) });
      expect(res.status).toBe(403);
      expect(String(res.json["error"])).toContain("github.com/acme/team-code");
    });

    it("once it lists the team's repo it is allowed; its list is the vault's, from the row", async () => {
      await vault.update({ where: { key: mineKey }, data: { config: config(mineKey, teamTemplate, [MY_REPO, TEAM_REPO]) } });
      const res = await call({ body: body({ profile: mineKey, template: teamTemplate }) });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ allowed: true });
    });

    it("a workspace profile on a template no row without an owner and no profile in code names gets no list", async () => {
      const res = await call({ body: body({ profile: lostKey, template: `nobody-${tag}-template` }) });
      expect(res.status).toBe(403);
      expect(String(res.json["error"])).toContain("are not on record");
    });

    it("a workspace's own row never puts a template on record, even its own", async () => {
      // the only row naming this template belongs to workspace A itself
      expect((await call({ body: body({ profile: lostKey, template: `nobody-${tag}-template` }) })).status).toBe(403);
    });
  });

  it("guards: no service proof, a stranger's proof, a replayed proof, no session token, another session's token", async () => {
    expect((await call({ assertionHeader: null })).status).toBe(401);
    const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    const sessionId = `sess-${randomUUID()}`;
    const path = `${BASE}/sessions/${sessionId}/git-scope`;
    expect((await call({ sessionId, assertionHeader: assertion("POST", path, stranger) })).status).toBe(401);
    const once = assertion("POST", path);
    expect((await call({ sessionId, assertionHeader: once })).status).toBe(200);
    expect((await call({ sessionId, assertionHeader: once })).status).toBe(401);
    expect((await call({ bearer: null })).status).toBe(401);
    expect((await call({ bearer: "forged.token" })).status).toBe(401);
    expect((await call({ tokenSessionId: "another-session" })).status).toBe(403);
  });
});
