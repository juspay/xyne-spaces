import { beforeEach, describe, expect, it, vi } from "vitest";
import { isMessagingConversationId } from "../src/messaging-conversation.js";

const account = "acct_0123456789abcdef01234567";

describe("isMessagingConversationId", () => {
  it("takes a WhatsApp chat's id, with or without a task", () => {
    for (const id of [`whatsapp-${account}-helper-919800000000_s_whatsapp_net`, `whatsapp-cloud-${account}-my-agent-919800000000`, `whatsapp-${account}-helper-123_g_us-t-9f`]) {
      expect(isMessagingConversationId(id), id).toBe(true);
    }
  });

  it("takes no Spaces thread, chat or other id", () => {
    for (const id of [
      "cmrxqlmnj16r79h08f92j9q6f",
      "6f1c2b9a-1111-4222-8333-444455556666",
      "chat-6f1c2b9a-1111-4222-8333-444455556666",
      "slack-T1-C1-1712345678_000100",
      "scheduled_1",
      "app_1",
      "whatsapp-6f1c2b9a-1111-4222-8333-444455556666",
      `whatsapp-${account}`,
      `whatsapp-${account}-helper`,
      `chat-whatsapp-${account}-helper-1`,
      `whatsapp-${account}-helper-1\ncmrxqlmnj16r79h08f92j9q6f`,
      `whatsapp-${account.toUpperCase()}-helper-1`,
    ]) {
      expect(isMessagingConversationId(id), id).toBe(false);
    }
  });
});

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

  it("clears a WhatsApp chat without a signature", async () => {
    expect(await clear({ conversationId: `whatsapp-${account}-helper-1`, agentSlug: "helper" })).toBe(200);
    expect(deleteSession).toHaveBeenCalledTimes(1);
  });
});
