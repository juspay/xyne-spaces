import { beforeEach, expect, it, vi } from "vitest";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";
import type { DispatchRequest } from "xyne-claw-shared/mcp/protocol";

const issued = vi.hoisted(() => vi.fn());
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock("../lib/data-plane.js", () => ({
  closeMcpSessions: vi.fn(),
  connectionActor: async (userId: string, orgId = "org-1") => ({ orgId, userId }),
  // As the real one: the reply parsed by the caller's schema.
  dispatchIssued: async (actor: unknown, dispatch: unknown, result: { parse(v: unknown): unknown }) => result.parse(await issued(actor, dispatch)),
}));

const { mcpExecutor } = await import("./executor.js");
const dispatch = { tool: "send" } as unknown as DispatchRequest;

beforeEach(() => issued.mockReset());

it("lists for the run's org, and calls for the person", async () => {
  issued.mockResolvedValue({ tools: [{ name: "send" }] });
  expect(await mcpExecutor().listTools("agent", dispatch, "org-a")).toEqual([{ name: "send", description: "", inputSchema: {} }]);
  expect(issued).toHaveBeenLastCalledWith({ orgId: "org-a", userId: "agent" }, { tool: "send", action: "list" });

  issued.mockResolvedValue({ content: "sent", isError: false });
  expect(await mcpExecutor().callTool("u1", dispatch)).toEqual({ content: "sent" });
  expect(issued).toHaveBeenLastCalledWith({ orgId: "org-1", userId: "u1" }, { tool: "send", action: "call" });
});

it("throws a failed call with the server's message", async () => {
  issued.mockResolvedValue({ content: "no such channel", isError: true });
  const failed = mcpExecutor().callTool("u1", dispatch);
  await expect(failed).rejects.toBeInstanceOf(ToolResultError);
  await expect(failed).rejects.toThrow("no such channel");
});
