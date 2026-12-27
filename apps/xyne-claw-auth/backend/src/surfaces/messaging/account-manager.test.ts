import { afterAll, expect, it, vi } from "vitest";

/** A `logout` for an account this pod runs: the device is unlinked, unless the account was logged in again since. */
const state = vi.hoisted(() => ({ hear: undefined as ((m: { op: string; accountId: string }) => void) | undefined, desired: "running", stopped: [] as string[] }));
const account = () => ({ id: "acc-1", channel: "whatsapp", config: { label: "Team", desiredState: state.desired } });

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../redis.js", () => ({ redisService: { getConnection: () => ({ del: async () => 1, duplicate: () => ({ on: vi.fn(), brpop: () => new Promise(() => {}), quit: async () => "OK" }) }) } }));
vi.mock("../../lib/session-note.js", () => ({ readNote: vi.fn(), signNote: vi.fn() }));
vi.mock("./delivery.js", () => ({ OUTBOX_PREFIX: "o:", outboxKey: (id: string) => `o:${id}`, PartialSendError: class extends Error {}, postOutboxReply: vi.fn(), sendOutbound: vi.fn() }));
vi.mock("./inbound.js", () => ({ handleInbound: vi.fn() }));
vi.mock("./placement.js", () => ({
  acquireLease: async () => true,
  publishControl: async () => undefined,
  releaseLease: async () => undefined,
  renewLease: async () => "renewed",
  subscribeControl: (fn: (m: { op: string; accountId: string }) => void) => ((state.hear = fn), async () => undefined),
}));
vi.mock("./plugin.js", () => {
  const plugin = { key: "whatsapp", transport: "connection", startAccount: async () => ({}), stopAccount: async (_h: unknown, reason: string) => void state.stopped.push(reason) };
  return { getChannel: () => plugin, listChannels: () => [plugin] };
});
vi.mock("./store.js", () => ({
  listRunnableAccounts: async () => (state.desired === "running" ? [account()] : []),
  authStateFor: () => ({}),
  getAccount: async () => account(),
  toChannelAccount: (row: unknown) => row,
  updateAccountConfig: async () => undefined,
}));

const { accountManager } = await import("./account-manager.js");
afterAll(() => accountManager.stop());

it("logs an account out only while it is meant to be stopped", async () => {
  accountManager.start();
  await vi.waitFor(() => expect(accountManager.owns("acc-1")).toBe(true));
  state.hear!({ op: "logout", accountId: "acc-1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(state.stopped).toEqual([]);
  state.desired = "stopped";
  state.hear!({ op: "logout", accountId: "acc-1" });
  await vi.waitFor(() => expect(state.stopped).toEqual(["logout"]));
});
