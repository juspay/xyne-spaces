import { expect, it, vi } from "vitest";

/** A deleted chat's key goes as the person whose chat it was, in its org, also once they have left it. */
const m = vi.hoisted(() => ({ deletedAs: [] as unknown[] }));
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const { currentPrincipal } = await import("../acl/principal.js");
const past = new Date(0);
const db = memoryDb({
  Organization: [{ id: "org-1", status: "ACTIVE" }],
  User: ["stays", "left"].map((id) => ({ id, orgId: "org-1" })),
  OrgMember: [{ id: "m1", userId: "stays", orgId: "org-1", leftAt: null }, { id: "m2", userId: "left", orgId: "org-1", leftAt: past }],
  ConversationKeyDeletion: ["stays", "left"].map((userId) => ({ id: `n-${userId}`, userId, orgId: "org-1", conversationId: `c-${userId}`, nextTryAt: past })),
});
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../config.js", () => ({ CONFIG: { clawEncryptionUrl: "http://vault" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../lib/vault-shred.js", () => ({ FIRST_RETRY_MS: 1000, deleteNotedKey: async () => void m.deletedAs.push(currentPrincipal()) }));
const { deleteDueKeys } = await import("./key-deletion-sweeper.js");

it("deletes each due key as its person in the chat's org", async () => {
  await deleteDueKeys();
  expect(m.deletedAs).toEqual(["stays", "left"].map((userId) => expect.objectContaining({ kind: "user", userId, orgId: "org-1" })));
});
