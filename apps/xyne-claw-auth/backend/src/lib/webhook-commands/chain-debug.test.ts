import { expect, it, vi } from "vitest";

const { memoryDb } = await import("../../acl/memory-db.testkit.js");
const { runAs } = await import("../../acl/principal.js");
const db = memoryDb({
  ChannelAgentChainBinding: [
    { id: "b1", orgId: "org-1", entryAgentSlug: "helper", channelId: "chan-other", userId: "user-other", enabled: true, workflow: { name: "Quiet workflow", isPublished: true } },
  ],
});
vi.mock("../../db.js", () => ({ prisma: db.client }));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
const { handleChainDebug } = await import("./chain-debug.js");

async function debug(agentSlug: string): Promise<string> {
  const reply = vi.fn(async (_text: string) => undefined);
  const ctx = { agent: { slug: agentSlug, orgId: "org-1" }, payload: { conversationId: "conv", channelId: "chan-here", userId: "user-here" }, reply };
  await runAs({ kind: "user", userId: "user-here", ids: ["user-here"], orgId: "org-1" }, () => handleChainDebug(ctx as never));
  return reply.mock.calls[0]![0];
}

it("with no binding here, says only how many others the agent has", async () => {
  const text = await debug("helper");
  expect(text).toContain("another channel or user): 1.");
  for (const detail of ["Quiet workflow", "chan-other", "user-other"]) expect(text).not.toContain(detail);
});

it("says when the agent starts no workflow", async () => {
  expect(await debug("lonely")).toContain("not the entry agent of any workflow");
});
