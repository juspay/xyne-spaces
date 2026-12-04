import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./internal-call.js", () => ({ serviceCallsConfigured: () => true, runtimeAuthHeaders: (method: string) => ({ "x-service-assertion": `test:xyne-claw:${method}` }), selfAuthHeaders: (method: string, _url: string, user?: { userId?: string }) => ({ "x-service-assertion": `test:xyne-claw-auth:${method}`, ...(user?.userId ? { "x-session-token": `run:${user.userId}` } : {}) }), selfCallRunToken: (u: { userId: string }) => `run:${u.userId}` }));
import type { LocalHarnessRun } from "@prisma/client";

const state = vi.hoisted(() => ({
  run: null as LocalHarnessRun | null,
  devices: [] as Array<{ id: string }>,
  dispatchArgs: [] as Array<Record<string, unknown>>,
  fallbackBody: null as Record<string, unknown> | null,
  fetchBodies: [] as Array<Record<string, unknown>>,
  boundaryInputs: [] as Array<{ actor: Record<string, unknown>; body: Record<string, unknown> }>,
  finished: [] as string[],
  started: [] as Array<Record<string, unknown>>,
}));

vi.mock("../config.js", () => ({
  CONFIG: { internalUrl: "http://auth.local" },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    start: vi.fn(async (input: Record<string, unknown>) => {
      state.started.push(input);
      return {};
    }),
  },
}));

vi.mock("../repositories/localHarnessRepository.js", () => ({
  localHarnessRepository: {
    findRunByPendingActionId: vi.fn(async () => state.run),
    listOnlineDevicesForProvider: vi.fn(async () => state.devices),
    finishAwaitingApproval: vi.fn(async (runId: string) => {
      state.finished.push(runId);
    }),
  },
}));

vi.mock("./local-harness.js", () => ({
  isLocalHarnessProvider: (v: unknown) => v === "codex-cli" || v === "claude-code",
  readServerFallback: vi.fn(async () => state.fallbackBody),
  withoutProviderCredentials: (body: Record<string, unknown>) => {
    if (!("providerConfigs" in body)) return body;
    const { providerConfigs: _credentials, ...rest } = body;
    return rest;
  },
  dispatchLocalHarnessRun: vi.fn(async (args: Record<string, unknown>) => {
    state.dispatchArgs.push(args);
    return { sessionId: "resumed-session", runId: "run-2" };
  }),
}));

vi.mock("../surfaces/spaces/dispatch.js", () => ({
  dispatchSpacesRun: vi.fn(async (input: { actor: Record<string, unknown>; body: Record<string, unknown> }) => {
    state.boundaryInputs.push(input);
    return { ok: true, sessionId: "server-session" };
  }),
}));

vi.mock("../routes/webhook.js", () => ({
  getSession: vi.fn(async () => null),
  setSession: vi.fn(async () => undefined),
}));

function makeRun(overrides: Partial<LocalHarnessRun> = {}): LocalHarnessRun {
  return {
    id: "run-1",
    sessionId: "sess-1",
    userId: "user-1",
    orgId: "org-1",
    agentSlug: "assistant",
    provider: "codex-cli",
    model: "gpt-5",
    status: "awaiting_approval",
    cliSessionId: "cli-thread-1",
    progressUrl: "http://auth.local/claw/api/v1/internal/run-stream/s1/progress",
    callbackUrl: "http://auth.local/claw/api/v1/internal/run-stream/s1/callback?assistantMessageId=msg-1",
    pendingActionId: "sig-1",
    envelope: {
      conversationId: "conv-1",
      agentName: "Assistant",
      systemPrompt: "be helpful",
    },
    ...overrides,
  } as unknown as LocalHarnessRun;
}

describe("resumeLocalHarnessRunForAction", () => {
  beforeEach(() => {
    vi.resetModules();
    state.run = makeRun();
    state.devices = [{ id: "device-1" }];
    state.dispatchArgs = [];
    state.fetchBodies = [];
    state.boundaryInputs = [];
    state.finished = [];
    state.started = [];
    state.fallbackBody = {
      userId: "user-1",
      agentSlug: "assistant",
      task: "original",
      context: "prior",
      // Credential material the replay must NOT carry, plus the selection it must keep.
      providerConfigs: { codex: { apiKey: "sk-live-secret", model: "gpt-5" } },
      provider: "codex",
      providerOrder: ["codex", "litellm"],
    };
    vi.stubGlobal("fetch", vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (typeof init?.body === "string") state.fetchBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify({ success: true, sessionId: "server-session" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
  });

  it("does nothing when no harness run owns the action", async () => {
    state.run = null;
    const { resumeLocalHarnessRunForAction } = await import("./local-harness-approval.js");
    const outcome = await resumeLocalHarnessRunForAction({
      userId: "user-1", signature: "sig-1", tool: "spaces-create-ticket", approved: true, resultText: "done",
    });
    expect(outcome.handled).toBe(false);
    expect(state.dispatchArgs).toHaveLength(0);
  });

  it("re-dispatches to the same device with the CLI session id on approval", async () => {
    const { resumeLocalHarnessRunForAction } = await import("./local-harness-approval.js");
    const outcome = await resumeLocalHarnessRunForAction({
      userId: "user-1", signature: "sig-1", tool: "spaces-create-ticket", approved: true, resultText: "XYNE-42 created",
    });

    expect(outcome).toMatchObject({ handled: true, sessionId: "resumed-session" });
    expect(state.finished).toEqual(["run-1"]);
    expect(state.dispatchArgs).toHaveLength(1);
    const args = state.dispatchArgs[0]!;
    expect(args["resumeSessionId"]).toBe("cli-thread-1");
    expect(args["conversationId"]).toBe("conv-1");
    expect(args["task"]).toBe(
      "The user approved spaces-create-ticket. Tool result:\nXYNE-42 created\nContinue from where you stopped.",
    );
    expect(args["callbackUrl"]).not.toContain("assistantMessageId");
    expect(args["progressUrl"]).toBe(state.run!.progressUrl);
    expect(state.started[0]).toMatchObject({ sessionId: "resumed-session", conversationId: "conv-1" });
  });

  it("re-dispatches with the rejection text when the user declines", async () => {
    const { resumeLocalHarnessRunForAction, rejectionResultText } = await import("./local-harness-approval.js");
    await resumeLocalHarnessRunForAction({
      userId: "user-1", signature: "sig-1", tool: "spaces-send-message", approved: false,
      resultText: rejectionResultText("spaces-send-message"),
    });

    const args = state.dispatchArgs[0]!;
    expect(args["task"]).toContain("The user rejected spaces-send-message");
    expect(args["task"]).toContain("without retrying it");
  });

  it("falls back to a server run when no device is online", async () => {
    state.devices = [];
    const { resumeLocalHarnessRunForAction } = await import("./local-harness-approval.js");
    const outcome = await resumeLocalHarnessRunForAction({
      userId: "user-1", signature: "sig-1", tool: "spaces-create-ticket", approved: true, resultText: "XYNE-42 created",
    });

    expect(outcome).toMatchObject({ handled: true, fellBackToServer: true });
    expect(state.dispatchArgs).toHaveLength(0);
    // Goes through the shared run layer in-process — no self-HTTP call at all.
    expect(state.fetchBodies).toHaveLength(0);
    expect(state.boundaryInputs).toHaveLength(1);
    const { actor, body } = state.boundaryInputs[0]!;

    // Identity is the run ROW, not the stashed body.
    expect(actor).toEqual({ kind: "harnessFallback", userId: "user-1", orgId: "org-1", agentSlug: "assistant" });
    expect(body["userId"]).toBeUndefined();

    // Decrypted provider keys are never replayed, but selection survives.
    expect(body["providerConfigs"]).toBeUndefined();
    expect(body["provider"]).toBe("codex");
    expect(body["providerOrder"]).toEqual(["codex", "litellm"]);
    expect(body["task"]).toContain("The user approved spaces-create-ticket");
    expect(String(body["context"])).toContain("prior");
    expect(String(body["context"])).toContain("XYNE-42 created");
  });
});
