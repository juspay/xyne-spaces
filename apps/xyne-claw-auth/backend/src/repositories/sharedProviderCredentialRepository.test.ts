import { beforeEach, expect, it, vi } from "vitest";

const { shared, user, agent } = vi.hoisted(() => {
  const table = () => ({ updateMany: vi.fn(), findUnique: vi.fn() });
  return { shared: table(), user: table(), agent: table() };
});
vi.mock("../db.js", () => ({ prisma: { sharedProviderCredential: shared, userProviderCredentials: user, agentProviderCredentials: agent } }));

const { sharedProviderCredentialRepository } = await import("./sharedProviderCredentialRepository.js");
const { rowWriter } = await import("../lib/model-credential-rows.js");

const row = { id: "sh-1", orgId: "org-1", ownerUserId: "u2" };
const key = { encryptedKey: "ct", iv: null, authTag: null, facts: {} };

beforeEach(() => {
  shared.updateMany.mockReset().mockResolvedValue({ count: 1 });
  shared.findUnique.mockReset().mockResolvedValue(row);
});

it("a new owner is written with their key, on the row as it was read", async () => {
  expect(await sharedProviderCredentialRepository.replaceKey(row, "u1", { ciphertext: "ct", facts: {} }, "api_key")).toBe(true);
  expect(shared.updateMany).toHaveBeenCalledWith({ where: row, data: { ...key, ownerUserId: "u1", authType: "api_key" } });
  await sharedProviderCredentialRepository.replaceKey(row, "u1", { ciphertext: "ct", facts: {} }, null);
  expect(shared.updateMany.mock.lastCall![0].data).toHaveProperty("authType", null);
  shared.updateMany.mockResolvedValue({ count: 0 });
  expect(await sharedProviderCredentialRepository.replaceKey(row, "u1", { ciphertext: "ct", facts: {} })).toBe(false);
});

it("a refreshed key is kept only while the row is still its owner's", async () => {
  const write = await rowWriter({ org: "org-1", sub: "u2", path: "creds/shared/sh-1" });
  expect(await write!(key)).toBe(true);
  expect(shared.updateMany).toHaveBeenCalledWith({ where: row, data: key });
  shared.updateMany.mockResolvedValue({ count: 0 });
  expect(await write!(key)).toBe(false);
});

it.each([
  ["a person's", user, { org: "org-1", sub: "u1", path: "creds/user/codex" }, { sharedCredentialId: null, user: { orgId: "org-1" } }, { userId: "u1" }],
  ["an agent's", agent, { org: "org-1", sub: "agent", agt: "a1", path: "creds/agent/codex" }, { sharedCredentialId: null, agent: { orgId: "org-1" } }, { agentId: "a1" }],
])("%s refreshed key is kept unless a shared one took its place meanwhile", async (_whose, table, scope, found, owner) => {
  table.findUnique.mockResolvedValue(found);
  table.updateMany.mockResolvedValue({ count: 1 });
  const write = await rowWriter(scope);
  expect(await write!(key)).toBe(true);
  expect(table.updateMany).toHaveBeenCalledWith({ where: { ...owner, provider: "codex", sharedCredentialId: null }, data: key });
  table.updateMany.mockResolvedValue({ count: 0 });
  expect(await write!(key)).toBe(false);
});
