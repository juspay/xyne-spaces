import { beforeEach, describe, expect, it, vi } from "vitest";

const { checkCommand, deleteSession } = vi.hoisted(() => ({ checkCommand: vi.fn(), deleteSession: vi.fn(async (_key: string) => {}) }));
vi.mock("../src/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), checkCommand }));
vi.mock("../src/session-store.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), deleteSession }));

const { runRouter } = await import("../src/routes/run.js");
const { SignatureRefusedError } = await import("../src/data-plane.js");

async function clear(body: Record<string, unknown>): Promise<number> {
  const layers = (runRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> }).stack;
  let status = 200;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json: () => res,
  };
  await layers.find((l) => l.route?.path === "/clear-session")!.route!.stack.at(-1)!.handle({ body }, res);
  return status;
}

describe("POST /clear-session", () => {
  const signed = { scopeToken: "scope", deviceSignature: "d.p.s", message: "msg" };
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears the session the data plane answers with, whatever the request names", async () => {
    checkCommand.mockResolvedValueOnce({ user: "u1", agent: "helper", conversation: "conv" });
    expect(await clear({ userId: "u2", conversationId: "other", agentSlug: "else", signed })).toBe(200);
    expect(checkCommand).toHaveBeenCalledWith("/clear", signed);
    expect(deleteSession.mock.calls).toEqual([["conv_helper"]]);
  });

  it("clears nothing when the command is refused, not checked or not signed", async () => {
    checkCommand.mockRejectedValueOnce(new SignatureRefusedError("command", "command-used"));
    expect(await clear({ conversationId: "conv", agentSlug: "helper", signed })).toBe(403);
    checkCommand.mockRejectedValueOnce(new Error("unreachable"));
    expect(await clear({ conversationId: "conv", agentSlug: "helper", signed })).toBe(502);
    expect(await clear({ conversationId: "conv", agentSlug: "helper" })).toBe(403);
    expect(deleteSession).not.toHaveBeenCalled();
  });
});
