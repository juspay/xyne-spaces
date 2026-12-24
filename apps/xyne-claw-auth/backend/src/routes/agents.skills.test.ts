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
const agent = { id: "agent", orgId: "org", ownerUserId: "owner", slug: "helper", scope: "global", skills };

vi.mock("../db.js", () => ({
  prisma: {
    agent: { findFirst: async () => agent, findUnique: async () => agent, findMany: async () => [agent] },
    agentSkill: { findMany: async () => skills },
  },
}));
vi.mock("../middleware/agent-acl.js", async (original) => ({
  ...(await original<object>()),
  isAgentAdmin: async (id: string) => id === "admin",
  isRequestAgentAdmin: async () => false,
}));
vi.mock("../lib/agent-run-health.js", () => ({}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));

const { agentsRouter } = await import("./agents.js");

function get(url: string, userId: string) {
  return runAs({ kind: "user", userId, ids: [userId], orgId: "org" }, () => new Promise<unknown>((resolve, reject) => {
    const req = {
      method: "GET", url, originalUrl: url, headers: { "x-user-id": userId, "x-org-id": "org" },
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
