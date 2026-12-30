import { expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));
vi.mock("../lib/credentials-loader.js", () => ({ loadEffectiveCredentials: async () => ({ credentials: { token: "t" } }) }));
vi.mock("../lib/users-jit.js", () => ({ spacesUserIdForClawUser: async () => "spaces-u1" }));
vi.mock("./canvasContent.js", () => ({ decryptCanvasBlob: vi.fn() }));
vi.mock("xyne-claw-shared/mcp/xyne-spaces-client", () => ({ search: vi.fn(), spacesFetch: vi.fn() }));
vi.mock("xyne-claw-shared/mcp/spaces-api/canvases-calls", () => ({ listClawCanvases: list, countClawCanvases: vi.fn() }));

const { fetchUserCanvases } = await import("./userMemoryFetcher.js");

it("counts no canvas line as the user's, not even in a private canvas they made", async () => {
  list.mockResolvedValue([{ id: "cv1", workspaceId: "w1", title: "Plan", visibility: "PRIVATE", channelId: null, createdBy: "spaces-u1", updatedAt: "2026-01-02T00:00:00Z", source: null, content: "The user likes short notes." }]);
  const [record] = await fetchUserCanvases("u1", { from: new Date(0), to: new Date() });
  expect(record).toMatchObject({ id: "cv1", type: "canvas", text: "The user likes short notes." });
  expect(record!.ownLines).toBeUndefined();
});
