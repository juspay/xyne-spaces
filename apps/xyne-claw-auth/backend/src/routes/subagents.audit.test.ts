import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const PROMPT = "You are a careful reviewer of secret plans";
const row = {
  id: "sub-1", name: "reviewer", orgId: "org-1", createdByUserId: "user-1", enabled: true,
  description: "Reviews", progressLabels: [], systemPrompt: "marker-1", paramName: "task", paramDescription: "The task",
  tools: {}, mcpInstanceMap: null, fast: false, checks: null, checksVersion: 0, samples: null, model: null, budget: null, skills: [],
};
const mocks = vi.hoisted(() => ({
  audit: vi.fn(), create: vi.fn(), update: vi.fn(), validate: vi.fn(), storeText: vi.fn(), unshare: vi.fn(), shares: vi.fn(), find: vi.fn(), replaceSkills: vi.fn(), passkey: vi.fn(), disable: vi.fn(), upsert: vi.fn(),
}));

vi.mock("../lib/audit.js", () => ({ writeAuditLog: mocks.audit }));
vi.mock("../db.js", () => ({ prisma: { subagentDefinition: { findUnique: async () => null, delete: async () => null } } }));
vi.mock("../repositories/index.js", () => ({
  subagentDefinitionRepository: {
    findByName: mocks.find, create: mocks.create, update: mocks.update,
    disable: mocks.disable, enable: async () => row, replaceSkills: mocks.replaceSkills,
  },
  subagentShareRepository: {
    listBySubagent: mocks.shares,
    upsert: mocks.upsert,
    delete: mocks.unshare,
  },
  userRepository: { findById: async (id: string) => ({ id, orgId: "org-1" }) },
}));
vi.mock("../middleware/agent-acl.js", () => ({ getRequesterId: () => "user-1", getOrgId: () => "org-1", isAgentAdmin: async () => true }));
vi.mock("../lib/admin-passkey.js", async (importOriginal) => ({ ...(await importOriginal<object>()), requireAdminPasskey: mocks.passkey }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/users-jit.js", () => ({ resolveCanonicalUserIdOrSelf: async (id: string) => id }));
vi.mock("../lib/subagent-resolver.js", async (importOriginal) => ({ ...(await importOriginal<object>()), validateSubagentInput: mocks.validate }));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), storeText: mocks.storeText }));
// The browser seals a typed prompt (routes/texts.ts); its sealed form is not what these tests are about.
vi.mock("./texts.js", async (importOriginal) => ({ ...(await importOriginal<object>()), textSource: () => ({ source: {} }) }));
vi.mock("../queue/fast-drift-sweeper.js", () => ({ runDriftCheck: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));

import { SUBAGENT_TEMPLATES } from "xyne-claw-shared";
import { HttpError } from "../lib/http.js";
import router from "./subagents.js";

type Handler = (req: Request, res: Response, next: (err?: unknown) => void) => unknown;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

/** Runs a route's handler to its answer, or to the error it passes on. */
function call(method: string, path: string, params: Record<string, string> = {}, body: unknown = {}): Promise<unknown> {
  const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;
  return new Promise((resolve) => {
    const res = { status() { return this; }, json: resolve };
    handler({ params, body, query: {}, headers: {} } as unknown as Request, res as unknown as Response, resolve);
  });
}

const input = { name: "reviewer", description: "Reviews", progressLabels: [], systemPrompt: PROMPT, paramName: "task", paramDescription: "The task", tools: {}, mcpInstanceMap: {}, skillIds: [] };
const name = { name: "reviewer" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue(row);
  mocks.passkey.mockResolvedValue(undefined);
  mocks.disable.mockResolvedValue(row);
  mocks.upsert.mockResolvedValue({ userId: "user-2", role: "EDITOR", user: {}, createdAt: new Date(0) });
  mocks.find.mockResolvedValue(row);
  mocks.update.mockImplementation(async (_name: string, _org: string, data: Record<string, unknown>) => ({ ...row, ...(data["systemPrompt"] ? { systemPrompt: data["systemPrompt"] } : {}), ...(data["description"] ? { description: data["description"] } : {}) }));
  mocks.validate.mockResolvedValue(input);
  mocks.storeText.mockResolvedValue({ marker: "marker-2", facts: {}, changed: true });
  mocks.unshare.mockResolvedValue(row);
  mocks.shares.mockResolvedValue([]);
});

describe("subagent audit rows", () => {
  it.each([
    ["create", "SUBAGENT_CREATED", "", {}, () => call("post", "/", {}, input)],
    ["clone", "SUBAGENT_CREATED", "", { templateId: SUBAGENT_TEMPLATES[0]!.id }, () => call("post", "/templates/:id/clone", { id: SUBAGENT_TEMPLATES[0]!.id })],
    ["update", "SUBAGENT_UPDATED", " description, systemPrompt", { changed: ["description", "systemPrompt"] }, () => {
      mocks.validate.mockResolvedValue({ ...input, description: "Reviews plans" });
      return call("put", "/:name", name, { ...input });
    }],
    ["disable", "SUBAGENT_UPDATED", "", {}, () => call("delete", "/:name", name)],
    ["enable", "SUBAGENT_UPDATED", "", {}, () => {
      mocks.find.mockResolvedValue({ ...row, enabled: false });
      return call("post", "/:name/enable", name);
    }],
    ["share", "SUBAGENT_UPDATED", " user-2", { userId: "user-2", role: "EDITOR" }, () => call("post", "/:name/shares", name, { userIdOrEmail: "user-2" })],
    ["unshare", "SUBAGENT_UPDATED", " user-2", { userId: "user-2" }, () => call("delete", "/:name/shares/:userId", { ...name, userId: "user-2" })],
  ])("%s writes one row with who, which and ids or field names only", async (kind, eventType, note, detail, act) => {
    await act();
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith({
      orgId: "org-1", actorUserId: "user-1", eventType, targetId: "sub-1", description: `Subagent sub-1: ${kind}${note}`, metadata: { kind, ...detail },
    });
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(PROMPT);
  });

  it("names a text that changed under the marker the row already holds, also when the skills can't be saved", async () => {
    mocks.storeText.mockResolvedValue({ marker: "marker-1", facts: {}, changed: true });
    mocks.replaceSkills.mockRejectedValueOnce(new Error("no such skill"));
    await call("put", "/:name", name, input);
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: { kind: "update", changed: ["systemPrompt"] } }));
  });

  it("names a prompt that was stored before the samples were refused", async () => {
    mocks.validate.mockResolvedValue({ ...input, samples: [{ input: "a", expected: "b" }] });
    mocks.storeText.mockResolvedValueOnce({ marker: "marker-1", facts: {}, changed: true }).mockRejectedValueOnce(new Error("text-changed"));
    await call("put", "/:name", name, input);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: { kind: "update", changed: ["systemPrompt"] } }));
  });

  it("writes none when the passkey for another person's subagent is refused", async () => {
    mocks.find.mockResolvedValue({ ...row, createdByUserId: "user-3" });
    mocks.passkey.mockRejectedValue(new HttpError(403, "admin-passkey-required"));
    await call("delete", "/:name", name);
    await call("post", "/:name/shares", name, { userIdOrEmail: "user-2" });
    expect(mocks.passkey).toHaveBeenCalledTimes(2);
    expect(mocks.disable).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("writes none when nothing was created, changed or removed", async () => {
    await call("post", "/:name/enable", name);
    mocks.storeText.mockRejectedValueOnce(new Error("refused"));
    await call("post", "/", {}, input);
    expect(mocks.create).toHaveBeenCalledOnce();
    mocks.validate.mockResolvedValue({ ...input, systemPrompt: "marker-1" });
    await call("put", "/:name", name, input);
    mocks.shares.mockResolvedValue([{ userId: "user-2", role: "EDITOR", user: {} }]);
    await call("post", "/:name/shares", name, { userIdOrEmail: "user-2" });
    mocks.unshare.mockRejectedValue(new Error("no such share"));
    await call("delete", "/:name/shares/:userId", { ...name, userId: "user-2" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
