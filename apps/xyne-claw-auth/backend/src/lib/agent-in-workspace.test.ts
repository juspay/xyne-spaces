import { expect, it, vi } from "vitest";

/** Which agent of a slug a workspace has added (agent-conversation.ts agentInWorkspace). */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const { runAs } = await import("../acl/principal.js");
const agent = (n: number) => ({ id: `ag-${n}`, slug: "helper", orgId: `org-${n}` });
const install = (n: number, workspaceId: string) => ({ agentId: `ag-${n}`, workspaceId, appId: `app-${n}`, botUserId: `bot-${n}`, agent: agent(n) });
const db = memoryDb({
  Agent: Array.from({ length: 51 }, (_, i) => agent(i)),
  AgentSpacesInstall: [install(50, "ws-1"), install(1, "ws-2"), install(2, "ws-2")],
});
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
const { agentInWorkspace } = await import("./agent-conversation.js");
const find = (slug: string, workspaceId: string) => runAs({ kind: "service", name: "xyne-spaces" }, () => agentInWorkspace(slug, workspaceId));

it("finds the added one, however many orgs have an agent of that name", async () => {
  expect(await find("helper", "ws-1")).toMatchObject({ ok: true, agent: { id: "ag-50", orgId: "org-50" }, install: { botUserId: "bot-50", workspaceId: "ws-1" } });
});

it("refuses when none is added, or more than one", async () => {
  expect(await find("helper", "ws-3")).toMatchObject({ ok: false, status: 403 });
  expect(await find("other", "ws-1")).toMatchObject({ ok: false, status: 403 });
  expect(await find("helper", "ws-2")).toMatchObject({ ok: false, status: 409 });
});
