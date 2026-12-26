import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ store: vi.fn(async (..._args: unknown[]) => ({ marker: "stored" })), remove: vi.fn(async () => undefined), update: vi.fn(async (_q: { data: Record<string, unknown> }) => ({ count: 1 })) }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findFirst: async () => ({ id: "run-1", orgId: "o1", userId: "u1", agentSlug: "ada", ratingComment: null }), updateMany: m.update } } }));
vi.mock("../lib/data-plane.js", () => ({ storeText: m.store, deleteNamedTexts: m.remove, heldOwnerOfRun: async () => ({ agentId: "a1" }), sealHeld: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { agentRunRepository } = await import("./agentRunRepository.js");
const row = { orgId: "o1", userId: "u1", agentId: "a1", runId: "run-1" };

beforeEach(() => vi.clearAllMocks());

it("passes a comment the browser sealed on as it came, with the version it edits", async () => {
  const source = { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "sig" };
  await agentRunRepository.rate("sess-1", "u1", "down", { source, base: 2 });
  expect(m.store).toHaveBeenCalledWith({ orgId: "o1", userId: "u1" }, "rating-comment", row, source, { base: 2 });
  expect(m.update.mock.calls[0]![0].data).toMatchObject({ rating: "down", ratingComment: "stored" });
});

it("stores a surface's text, and removes the comment when there is none", async () => {
  await agentRunRepository.rate("sess-1", "u1", "up", "nice");
  expect(m.store).toHaveBeenCalledWith({ orgId: "o1", userId: "u1" }, "rating-comment", row, { plain: "nice", reason: "rating" }, {});
  m.store.mockClear();
  for (const none of [null, undefined, "  "]) await agentRunRepository.rate("sess-1", "u1", "up", none);
  expect(m.store).not.toHaveBeenCalled();
  expect(m.remove).toHaveBeenCalledTimes(3);
});
