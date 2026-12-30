import { beforeEach, expect, it, vi } from "vitest";
import { adminChange, type AdminAction, adminPrompts, sendApproved } from "./admin-approval";
import { forgetClawOrg, listTarget } from "./device";
import { HttpError } from "./util";

const BASE = "https://claw.example/claw/api/v1";
const HELPER = { id: "agent-1", slug: "helper" };
const required = (more: object) => ({ success: false, error: "admin-passkey-required", ...more });
const agentDelete = required({ action: "agent-delete", target: "agent-1 helper", role: "agent-admin" });
const deleteHelper = { method: "DELETE", url: `${BASE}/agents/helper`, shown: HELPER, approves: "agent-delete" as const };
const answers = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const devices = { adminPasskey: vi.fn(), agentAdminPasskey: vi.fn() };
const notice = vi.fn();
const done = vi.fn();
const user = { name: "a@example.com", displayName: "A" };
const prompts = () => adminPrompts(devices as unknown as Parameters<typeof adminPrompts>[0], BASE, () => user, notice);

beforeEach(() => {
  vi.resetAllMocks();
  notice.mockReturnValue(done);
  devices.adminPasskey.mockResolvedValue("org-proof");
  devices.agentAdminPasskey.mockResolvedValue("agent-proof");
  forgetClawOrg();
  vi.stubGlobal("fetch", vi.fn(async () => answers(200, { success: true, data: { orgId: "org-1" } })));
});

it("sends a request once when the passkey isn't asked for", async () => {
  const approve = vi.fn();
  for (const res of [answers(200, {}), answers(403, { error: "Forbidden" }), answers(400, { error: "admin-passkey-required" })]) {
    const send = vi.fn(async () => res);
    expect(await sendApproved(deleteHelper, send, approve)).toBe(res);
    expect(send).toHaveBeenCalledOnce();
  }
  expect(approve).not.toHaveBeenCalled();
});

it("asks for the passkey and sends the same request once more, never a third time; a body as a function is made for each", async () => {
  const send = vi.fn(async (_body: unknown, _headers: object) => answers(403, agentDelete));
  let made = 0;
  const res = await sendApproved({ ...deleteHelper, body: async () => `{"n":${++made}}` }, send, prompts().approve);
  expect(res.status).toBe(403);
  expect(send.mock.calls).toEqual([['{"n":1}', {}], ['{"n":2}', { "x-claw-admin-passkey": "agent-proof" }]]);
  expect(devices.agentAdminPasskey.mock.calls).toEqual([[user, "org-1", "agent-delete", "agent-1 helper"]]);
  expect(notice).toHaveBeenCalledWith("delete the agent helper");
  expect(done).toHaveBeenCalledOnce();
});

it.each<[string, object, object]>([
  ["an action the table doesn't have", { action: "org-llm-endpoint" }, { approves: "org-llm-endpoint" }],
  ["a name every object has", { action: "constructor" }, { approves: "constructor" }],
  ["a request whose button asks for nothing", {}, { approves: undefined }],
  ["a request whose button asks for something else", {}, { approves: "agent-promote" }],
  ["another action on the same thing", { action: "agent-promote" }, { approves: ["agent-delete", "agent-promote"] }],
  ["another agent", { target: "agent-9 helper" }, {}],
  ["more than the request says", { target: "agent-1 helper user-3" }, {}],
  ["the other role", { role: "org-admin" }, {}],
  ["a role there is none of", { role: "share" }, {}],
  ["the agent that has the handle now, not the one shown", { target: "agent-9 helper" }, { shown: { id: "agent-1", slug: "helper" } }],
  ["something the page didn't show", {}, { shown: undefined }],
  ["another route", {}, { url: `${BASE}/agents/helper/promote` }],
  ["another method", {}, { method: "POST" }],
])("refuses %s", async (_name, answer, request) => {
  await expect(adminChange({ ...agentDelete, ...answer }, { ...deleteHelper, ...request })).rejects.toThrow("challenge-wrong-action");
});

it.each<[string, AdminAction, string, string]>([
  ["the path", "org-member-remove", "../organizations/org-1/members/user-9", "user-9"],
  ["the query", "role-grant", "../admin/roles?userId=user-9&role=SEARCH_EVAL_ACCESS#", "user-9 SEARCH_EVAL_ACCESS"],
])("a handle can't make the request another one through %s", async (_name, action, slug, target) => {
  const asked = required({ action, target, role: "org-admin" });
  const promote = { method: "POST", url: `${BASE}/agents/${slug}/promote`, shown: { id: "agent-1", slug }, approves: "agent-promote" as const };
  await expect(adminChange(asked, promote)).rejects.toThrow("challenge-wrong-action");
  // Nor does a query field stand in for one the request doesn't have.
  await expect(adminChange(asked, { ...promote, approves: action })).rejects.toThrow("challenge-wrong-action");
});

it("a row the page shows doesn't stand in for the request's own fields", async () => {
  const share = { method: "POST", url: `${BASE}/agents/helper/shares`, body: JSON.stringify({ userId: "user-3", role: "VIEWER" }), shown: { ...HELPER, userId: "user-9", role: "EDITOR" }, approves: "agent-share" as const };
  const asked = (target: string) => adminChange(required({ action: "agent-share", target, role: "agent-admin" }), share);
  expect((await asked("agent-1 helper user-3 VIEWER")).words).toBe("share the agent helper with user-3 as viewer");
  await expect(asked("agent-1 helper user-9 EDITOR")).rejects.toThrow("challenge-wrong-action");
});

it("shows a name only next to the id that is signed, on one line", async () => {
  const change = { method: "PATCH", url: `${BASE}/organizations/org-1/members/user-2`, body: JSON.stringify({ role: "OWNER" }), approves: "org-member-role" as const };
  const words = async (names: object) => (await adminChange(required({ action: "org-member-role", target: "user-2 OWNER", role: "org-admin", names }), change)).words;
  expect(await words({ "user-2": "Two (two@example.com)" })).toBe("change the role of user-2 (“Two (two@example.com)”) to owner");
  expect(await words({ "user-2": "Two”\n\u202e\u3164" })).toBe("change the role of user-2 (“Two”) to owner");
  expect(await words({ "user-9": "Nine" })).toBe("change the role of user-2 to owner");
});

it("a list is refused unless its hash is of these people and the page names each", async () => {
  const add = (names: object) => ({ method: "POST", url: `${BASE}/organizations/org-1/members/list`, body: JSON.stringify({ people: ["user-3", "user-2"], role: "MEMBER" }), shown: { names }, approves: "org-member-add-list" as const });
  const both = { "user-2": "Two", "user-3": "Three" };
  const asked = async (ids: string[]) => required({ action: "org-member-add-list", target: `MEMBER ${await listTarget(ids)}`, role: "org-admin" });
  expect((await adminChange(await asked(["user-2", "user-3"]), add(both))).words).toBe("add 2 people to the organization as members: Three, Two");
  await expect(adminChange(await asked(["user-2", "user-9"]), add(both))).rejects.toThrow("challenge-wrong-action");
  await expect(adminChange(await asked(["user-2", "user-3"]), add({ "user-2": "Two" }))).rejects.toThrow("challenge-wrong-action");
});

it("signs an org admin's change without the org, and only for these two roles", async () => {
  const revoke = { method: "POST", url: `${BASE}/admin/mcp-servers/acme/revoke-credentials`, approves: "mcp-connector-revoke" as const };
  expect(await prompts().approve(required({ action: "mcp-connector-revoke", target: "acme", role: "org-admin" }), revoke)).toBe("org-proof");
  expect(devices.adminPasskey.mock.calls).toEqual([[user, "mcp-connector-revoke", "acme"]]);
  expect(devices.agentAdminPasskey).not.toHaveBeenCalled();
});

it("says why a prompt didn't approve, and opens one at a time", async () => {
  const p = prompts();
  for (const [err, reason] of [
    [new HttpError(400, "passkey-cancelled"), "passkey-cancelled"],
    [new HttpError(400, "passkeys-unsupported"), "passkeys-unsupported"],
    [new HttpError(502, "Device service unavailable"), "claw-unreachable"],
    [new TypeError("Failed to fetch"), "claw-unreachable"],
    [new Error("NotReadableError"), "passkey-failed"],
  ] as const) await expect(p.ask("x", () => Promise.reject(err))).rejects.toMatchObject({ status: 403, reason });
  let finish = (): void => {};
  const first = p.ask("first", () => new Promise<void>((resolve) => { finish = resolve; }));
  await expect(p.ask("second", () => Promise.resolve())).rejects.toMatchObject({ reason: "passkey-prompt-open" });
  finish();
  await first;
  await p.ask("third", () => Promise.resolve());
  expect(done).toHaveBeenCalledTimes(7);
});
