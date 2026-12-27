import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { runAs } from "../acl/principal.js";

const skill = {
  orgId: "org", ownerUserId: "owner", scope: "personal", name: "Review", slug: "review",
  description: "Review a document", content: "Instructions", files: [{ relativePath: "notes.md" }],
};
const skills = [
  { skillId: "one", skill },
  { skillId: "two", skill: { ...skill, scope: "global" } },
];
const agent = { id: "agent", orgId: "org", ownerUserId: "editor", slug: "helper", scope: "global", skills };

vi.mock("../db.js", () => ({
  prisma: {
    agent: { findFirst: async () => agent, findUnique: async () => agent, findMany: async () => [agent], update: async () => agent },
    agentSkill: { findMany: async () => skills },
    agentShare: { findUnique: async () => null, findFirst: async () => null },
  },
}));
vi.mock("../middleware/agent-acl.js", async (original) => ({
  ...(await original<object>()),
  isAgentAdmin: async (id: string) => id === "admin",
  isRequestAgentAdmin: async () => false,
}));
vi.mock("../lib/agent-run-health.js", () => ({}));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: async () => undefined }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));

const { agentsRouter } = await import("./agents.js");

function get(url: string, userId: string, method = "GET", body?: object) {
  return runAs({ kind: "user", userId, ids: [userId], orgId: "org" }, () => new Promise<unknown>((resolve, reject) => {
    const req = {
      method, body, url, originalUrl: url, headers: { "x-user-id": userId, "x-org-id": "org" },
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
    };
    const res = {
      status() { return this; },
      json({ data }: { data: unknown }) { resolve(data); },
    };
    agentsRouter(req as unknown as Request, res as unknown as Response, (err) => reject(err ?? new Error(url)));
  }));
}

describe.each(["/helper", "/helper/skills", "/?view=full"])("GET /agents%s", (url) => {
  async function attached(userId: string) {
    const data = await get(url, userId);
    if (url === "/helper/skills") return data as typeof skills;
    return ((Array.isArray(data) ? data[0] : data) as typeof agent).skills;
  }

  it("lists personal skill metadata and includes global skill contents for an agent viewer", async () => {
    const rows = await attached("viewer");
    expect(rows).toMatchObject([{ skillId: "one", skill: { name: skill.name, description: skill.description, slug: skill.slug } }, skills[1]]);
    expect(rows[0]!.skill).not.toHaveProperty("content");
    expect(rows[0]!.skill).not.toHaveProperty("files");
  });

  it("includes personal skill contents for the skill owner and agent admins", async () => {
    expect(await attached("owner")).toEqual(skills);
    expect(await attached("admin")).toEqual(skills);
  });
});

describe("PUT /agents/:slug", () => {
  it("answers with a personal skill's contents only for people who can read it", async () => {
    const saved = await get("/helper", "editor", "PUT", { name: "Helper" }) as typeof agent;
    expect(saved.skills[0]!.skill).not.toHaveProperty("content");
    expect(saved.skills[1]).toEqual(skills[1]);
    expect((await get("/helper", "admin", "PUT", { name: "Helper" }) as typeof agent).skills).toEqual(skills);
  });
});
