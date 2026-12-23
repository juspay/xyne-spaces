import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testOrgTokenBox } from "./sandbox-environment/test-fixtures.js";

const store = new Map<string, string>();

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      setex: async (k: string, _ttl: number, v: string) => void store.set(k, v),
      // SET … PX ms NX: only when unset (the run-token lock).
      set: async (k: string, v: string) => (store.has(k) ? null : (store.set(k, v), "OK")),
      get: async (k: string) => store.get(k) ?? null,
      del: async (k: string) => void store.delete(k),
      exists: async (k: string) => (store.has(k) ? 1 : 0),
    }),
  },
}));
vi.mock("./service-assertion.js", () => ({
  serviceAuthHeaders: (aud: string, method: string, path: string) => ({ "x-service-assertion": `${aud} ${method} ${path}` }),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: () => {}, info: () => {}, error: () => {} }) }));
// claw-auth's own progress callbacks are function calls (lib/run-callbacks.ts).
const own = vi.hoisted(() => ({ postOwnCallback: vi.fn() }));
vi.mock("./run-callbacks.js", () => own);
vi.mock("./session-tokens.js", async (orig) => ({
  ...(await orig<typeof import("./session-tokens.js")>()),
  mintSessionToken: (c: { sessionId: string; userId: string }) => `tok-${c.sessionId}-${c.userId}`,
}));
vi.mock("../config.js", () => ({
  CONFIG: { clawDataPlaneUrl: "http://plane", clawEncryptionUrl: "http://enc", selfUrl: "http://claw-auth", litellmBaseUrl: "http://litellm:4000", xorUrl: "https://xor.example/v1/decisions", xorApiKey: "xor-key", litellmApiKey: "platform-key", litellmAutomationApiKey: "automation-key" },
}));

vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  MAX_RUN_CREDENTIALS: 64,
  runEncryptionScopeToken: (s: { creds: unknown[]; workspaceId?: string }) => `token-with-${s.creds.length}-creds${s.workspaceId ? `-in-${s.workspaceId}` : ""}`,
  mintEncryptionScopeToken: (s: { userId: string; creds: unknown[] }) => `scope-${s.userId}-${s.creds.length}-creds`,
}));

const { credentialHandle } = await import("./provider-credential-scope.js");
const { addRunCredentials, listRunCredential, prepareDataPlaneRun, sealedTaskRefusal, sealedTitleOf, claimTicketFor, cancelDataPlaneRun, streamKeysForRun, isTransitRun, DataPlaneError, taskCommandName, progressTargetFor, progressTargetOf, executeSpacesCall, runStartText, approvedRunIn, approveSandboxEnvironment, copySandboxOrgToken, dropPendingRequest, keepPendingOrgToken, keepSandboxAsk, listSandboxOrgTokens, listSandboxProfiles, replaceSandboxOrgToken, sandboxEnvironmentFiles, editSandboxProfile, resetSandboxProfile, setSandboxProfileEnabled } = await import("./data-plane.js");
const { markReplyStreaming, endReplyStream, takeUnfinished, forwardReplyDeltas } = await import("./data-plane-reply.js");

describe("taskCommandName", () => {
  it("reads the leading /command as the runtime's parser does", () => {
    expect(taskCommandName("  /Design a landing page")).toBe("/design");
    expect(taskCommandName("/record-skill")).toBe("/record-skill");
    expect(taskCommandName("/spec\nwith details")).toBe("/spec");
    expect(taskCommandName("/explainers please")).toBe("/explainers");
    expect(taskCommandName("please /design")).toBeUndefined();
    expect(taskCommandName("/")).toBeUndefined();
  });
});

type Call = { path: string; headers: Record<string, string>; body: Record<string, unknown> };
let calls: Call[] = [];
let titleMade = true;
let nextRef = 0;

/** A data plane that mints ids and remembers what it was sent. */
function fakePlane(status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ path, headers: init.headers, body });
      const json = (v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
      if (status !== 200) return json({ error: "nope" });
      if (path === "/v1/runs/start") {
        const keys = body["transitKeys"] as Array<{ id: string }> | undefined;
        // The task and context are sealed there; files are saved by name.
        const sealed = (text: string) => {
          const ref = `r_${String(nextRef++).padStart(24, "0")}`;
          return { ref, marker: `⟦ref:${ref}⟧`, facts: { chars: text.length, tokens: 1, empty: false } };
        };
        const files = body["files"] as Array<{ name: string }> | undefined;
        return json({
          runId: "run_1",
          claimTicket: "discarded",
          expiresAt: 1,
          // A /goal continuation and a card click have no task: the data plane writes it.
          task: sealed((body["task"] as string | undefined) ?? (body["card"] ? "card click" : `goal turn ${String(body["turn"])}`)),
          ...(typeof body["context"] === "string" ? { context: sealed(body["context"]) } : {}),
          ...(files ? { files: files.map((f) => f.name) } : {}),
          ...(keys ? { streamKeys: keys.map((k) => ({ keyId: k.id, epk: "e", box: "b" })) } : {}),
          ...(body["title"] === true ? { title: { ref: "r_title", marker: "⟦ref:r_title⟧" } } : {}),
        });
      }
      if (path === "/v1/runs/title") return json({ made: titleMade });
      if (path === "/v1/runs/cancel" || path === "/v1/runs/credentials") return json({ ok: true });
      if (path === "/v1/runs/reissue") return json({ runId: body["runId"], claimTicket: "ticket-2", expiresAt: 2 });
      if (path === "/v1/mcp/execute") return json({ result: { isError: true, httpStatus: 404, facts: { id: "t1" } } });
      const items = body["items"] as Array<{ text: string }>;
      return json({
        items: items.map((it) => {
          const ref = `r_${String(nextRef++).padStart(24, "0")}`;
          return { ref, marker: `⟦ref:${ref}⟧`, facts: { chars: it.text.length, tokens: 1, empty: false } };
        }),
      });
    }),
  );
}

/** A stored credential of user u1, and a run token scope listing `creds`. */
const cred = (path: string) => ({ org: "org-a", user: "u1", path });
const scope = (creds: Array<ReturnType<typeof cred>> = [], automation = false) => ({ sessionId: "s", orgId: "org-a", userId: "u1", creds, automation });

beforeEach(() => {
  calls = [];
  nextRef = 0;
  titleMade = true;
  store.clear();
});

afterEach(() => vi.unstubAllGlobals());

describe("prepareDataPlaneRun", () => {
  it("starts the run under the scope token, seals task and context, and hands out credential handles", async () => {
    fakePlane();
    const [claude, codex, copilot, unlisted] = [cred("creds/user/claude"), cred("creds/user/codex"), cred("creds/user/copilot"), cred("creds/user/openrouter")];
    const tokenScope = scope([claude, codex, copilot]);
    const run = await prepareDataPlaneRun({
      sessionId: "sess-1",
      scopeToken: "scope-jwt",
      tokenScope,
      task: "fix the login bug",
      context: "ticket text",
      message: "msg-1",
      providerConfigs: {
        claude: { apiKey: "sk-ant-api", model: "m", authType: "api_key", credential: claude },
        codex: { apiKey: "codex-bearer", model: "gpt", credential: codex },
        copilot: { apiKey: "gh-token", model: "gpt", credential: copilot },
        openrouter: { apiKey: "or-key", model: "x", credential: unlisted },
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: "/v1/runs/start", headers: { "x-claw-scope-token": "scope-jwt" }, body: { task: "fix the login bug", context: "ticket text" } });
    expect(JSON.parse(store.get("claw:data-plane-run:sess-1")!)).toEqual({ runId: "run_1", token: tokenScope, task: run.taskMeta });
    expect(run.taskMeta.command).toBeUndefined();
    // The runtime reads the replied-to message; the data plane isn't told (that would make it message-bound).
    expect(run.taskMeta.message).toBe("msg-1");
    expect(calls[0]!.body).not.toHaveProperty("message");
    expect(run.task.marker).toMatch(/^⟦ref:r_\d{24}⟧$/);
    expect(run.context?.facts.chars).toBe("ticket text".length);

    // Keys never leave: the runtime gets handles of credentials the token lists.
    expect(JSON.stringify(run)).not.toMatch(/sk-ant-api|codex-bearer|gh-token|or-key|fix the login|ticket text/);
    expect(run.providerConfigs?.["copilot"]).toBeUndefined();
    expect(run.providerConfigs?.["openrouter"]).toBeUndefined();
    expect(run.providerConfigs?.["claude"]).toEqual({ model: "m", authType: "api_key", apiKey: credentialHandle(claude) });
    expect(run.providerConfigs?.["codex"]?.apiKey).toMatch(/^cred-[0-9a-f]{16}$/);
    expect(run.platformCredentialRef).toBe("platform");
    expect(run.classifierCredentialRef).toBe("classifier");
  });

  it("keeps whether the run uses the automation key, and seals no empty context", async () => {
    fakePlane();
    const run = await prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", tokenScope: scope([], true), task: "x", context: "  ", providerConfigs: undefined });
    expect(run.context).toBeUndefined();
    expect(calls[0]!.body).not.toHaveProperty("context");
    expect(run.providerConfigs).toBeUndefined();
    expect(JSON.parse(store.get("claw:data-plane-run:s")!).token.automation).toBe(true);
  });

  it("refuses a run without a scope token, and surfaces data-plane failures", async () => {
    fakePlane();
    await expect(prepareDataPlaneRun({ sessionId: "s", scopeToken: undefined, task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() })).rejects.toBeInstanceOf(DataPlaneError);
    expect(calls).toHaveLength(0);
    fakePlane(401);
    await expect(prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() })).rejects.toMatchObject({ status: 401 });
  });
});

describe("claimTicketFor", () => {
  it("reissues a ticket for the session's run", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    expect(await claimTicketFor("sess-1")).toMatchObject({ runId: "run_1", claimTicket: "ticket-2", expiresAt: 2, platformCredentialRef: "platform", task: { facts: { chars: 1 } } });
    await expect(claimTicketFor("unknown")).rejects.toMatchObject({ status: 404 });
  });
});

describe("executeSpacesCall", () => {
  it("runs a Spaces call as the person, with no stored credential, and reads facts only", async () => {
    fakePlane();
    const dispatch = { tool: "spaces-create-ticket" } as never;
    expect(await executeSpacesCall({ actor: { orgId: "o1", userId: "u1" }, dispatch, argsJson: "{}" })).toEqual({ isError: true, httpStatus: 404, facts: { id: "t1" } });
    expect(calls).toEqual([
      { path: "/v1/mcp/execute", headers: expect.objectContaining({ "x-claw-scope-token": "scope-u1-0-creds" }), body: { dispatch, argsJson: "{}", proof: { spacesUser: true } } },
    ]);
  });
});

describe("cancelDataPlaneRun", () => {
  it("cancels the session's run; false when there is none or the data plane refuses", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    expect(await cancelDataPlaneRun("sess-1")).toBe(true);
    expect(calls.at(-1)).toMatchObject({ path: "/v1/runs/cancel", body: { runId: "run_1" } });
    expect(await cancelDataPlaneRun("unknown")).toBe(false);
    vi.unstubAllGlobals();
    fakePlane(500);
    expect(await cancelDataPlaneRun("sess-1")).toBe(false);
  });
});

describe("a stopped reply's words", () => {
  it("are kept per run at the stream's end and taken once by the session", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    await markReplyStreaming("run_1");
    await endReplyStream("run_1", [{ kind: "text", partId: "2:0", text: "Half of a sen" }]);
    expect(await takeUnfinished("sess-1")).toEqual([{ kind: "text", partId: "2:0", text: "Half of a sen" }]);
    expect(await takeUnfinished("sess-1")).toEqual([]);
  });

  it("wait for a stream still open to end", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-2", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    await markReplyStreaming("run_1");
    setTimeout(() => void endReplyStream("run_1", [{ kind: "text", partId: "1:0", text: "late words" }]), 250);
    expect(await takeUnfinished("sess-2")).toEqual([{ kind: "text", partId: "1:0", text: "late words" }]);
  });
});

describe("transit runs", () => {
  const key = { id: "laptop", publicKey: "B" + "A".repeat(86) };

  it("pass the browser's key at run start; the wrapped run key goes to the run's own user only", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-t", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope(), transit: { key, userId: "u1" }, approval: { deviceSignature: "dev_1.p.s" } });
    expect(calls.find((c) => c.path === "/v1/runs/start")!.body).toEqual({ task: "x", transitKeys: [key], deviceSignature: "dev_1.p.s" });
    expect(await streamKeysForRun("run_1", ["u1", "spaces-u1"])).toEqual([{ keyId: "laptop", epk: "e", box: "b" }]);
    expect(await streamKeysForRun("run_1", ["someone-else"])).toBeNull();
    expect(await isTransitRun("sess-t")).toBe(true);
  });

  it("other runs start under the user's delegation for the agent, if they gave one", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-p", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    expect(calls.find((c) => c.path === "/v1/runs/start")!.body).toEqual({ task: "x", delegation: true });
    expect(await isTransitRun("sess-p")).toBe(false);
  });
});

// A chat turn's device signature names sha256Hex(task): runs/start must get the user's text
// byte for byte, whatever claw-auth makes of it.
describe("runStartText", () => {
  it("sends the signed text unchanged, untrimmed", () => {
    expect(runStartText({ task: "fix it", signedTask: "  fix it\n" })).toEqual({ task: "  fix it\n" });
  });

  it("carries a /design prefix as the command, never in the task", () => {
    expect(runStartText({ task: "/design a login page", signedTask: "a login page" })).toEqual({ task: "a login page", command: "/design" });
  });

  it("sends /compact as typed, for the runtime to expand", () => {
    expect(runStartText({ task: "/compact the API bits", signedTask: "/compact the API bits" })).toEqual({
      task: "/compact the API bits",
      command: "/compact",
    });
  });

  it("takes a command claw-auth names (autoGoal) without changing the task", () => {
    expect(runStartText({ task: "ship the release", signedTask: "ship the release", command: "/goal" })).toEqual({ task: "ship the release", command: "/goal" });
  });

  it("keeps an unsigned run's task as claw-auth built it", () => {
    expect(runStartText({ task: "/goal ship it" })).toEqual({ task: "/goal ship it", command: "/goal" });
  });
});

describe("run approvals", () => {
  const key = { id: "laptop", publicKey: "B" + "A".repeat(86) };
  const convScope = () => ({ ...scope(), conversationId: "chat-1" });

  it("a chat turn starts with the signed text and the signature, and is the run later turns continue", async () => {
    fakePlane();
    await prepareDataPlaneRun({
      sessionId: "s1", scopeToken: "t", tokenScope: convScope(), task: "/design a page", signedTask: "a page ",
      context: undefined, providerConfigs: undefined, transit: { key, userId: "u1" }, approval: { deviceSignature: "dev_1.p.s" },
    });
    expect(calls[0]!.body).toEqual({ task: "a page ", transitKeys: [key], deviceSignature: "dev_1.p.s" });
    expect(await approvedRunIn("u1", "chat-1")).toEqual({ runId: "run_1", transitKey: key });
    expect(await approvedRunIn("u1", "chat-2")).toBeUndefined();
  });

  it("a sealed chat turn sends its box in place of any text; its command is only the one sent beside it", async () => {
    fakePlane();
    const sealedTask = { keyId: "intake-1", epk: "e", sealed: "s" };
    const run = await prepareDataPlaneRun({
      sessionId: "s5", scopeToken: "t", tokenScope: convScope(), task: "/spec ignored", sealedTask, command: "/design",
      context: undefined, providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s" },
    });
    expect(calls[0]!.body).toEqual({ sealedTask, command: "/design", deviceSignature: "dev_1.p.s" });
    expect(run.taskMeta.command).toBe("/design");
    calls = [];
    const plain = await prepareDataPlaneRun({
      sessionId: "s6", scopeToken: "t", tokenScope: convScope(), task: "/spec ignored", sealedTask,
      context: undefined, providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s" },
    });
    expect(calls[0]!.body).toEqual({ sealedTask, deviceSignature: "dev_1.p.s" });
    expect(plain.taskMeta).not.toHaveProperty("command");
    expect(await sealedTitleOf("s6")).toBeUndefined();
    calls = [];
    await prepareDataPlaneRun({
      sessionId: "s7", scopeToken: "t", tokenScope: convScope(), task: "", sealedTask, makeTitle: true,
      context: undefined, providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s" },
    });
    expect(calls[0]!.body).toEqual({ sealedTask, title: true, deviceSignature: "dev_1.p.s" });
    expect(await sealedTitleOf("s7")).toBe("⟦ref:r_title⟧");
    expect(calls.at(-1)).toMatchObject({ path: "/v1/runs/title", body: { runId: "run_1" } });
    titleMade = false;
    expect(await sealedTitleOf("s7")).toBeUndefined();
  });

  it("a thread message's run names the message", async () => {
    fakePlane();
    await prepareDataPlaneRun({
      sessionId: "s2", scopeToken: "t", tokenScope: convScope(), task: "Sent a message", context: "thread history",
      providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s", message: "0b4c-msg" },
    });
    expect(calls[0]!.body).toEqual({ task: "Sent a message", context: "thread history", deviceSignature: "dev_1.p.s", message: "0b4c-msg" });
    expect(await approvedRunIn("u1", "chat-1")).toEqual({ runId: "run_1" });
  });

  it("a card click names the card's message and the click, with no task, and is the run later turns continue", async () => {
    fakePlane();
    const card = { action: "start-goal", values: { b: 1, a: "x" } };
    const run = await prepareDataPlaneRun({
      sessionId: "s4", scopeToken: "t", tokenScope: convScope(), task: "/goal label", context: "the condition", message: "card-msg",
      providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s", message: "card-msg", card },
    });
    // The values go as the browser sent them: the data plane hashes their canonical JSON.
    expect(calls[0]!.body).toEqual({ context: "the condition", deviceSignature: "dev_1.p.s", message: "card-msg", card });
    expect(run.taskMeta.command).toBeUndefined();
    expect(run.taskMeta.message).toBeUndefined();
    expect(await approvedRunIn("u1", "chat-1")).toEqual({ runId: "run_1" });
  });

  it("a /goal turn continues the approved run with no task, context or files, and is never itself the run to continue", async () => {
    fakePlane();
    store.set("claw:approved-run:u1:chat-1", JSON.stringify({ runId: "run_origin" }));
    const run = await prepareDataPlaneRun({
      sessionId: "s3", scopeToken: "t", tokenScope: convScope(), task: "/goal turn 2", context: "notes",
      files: [{ name: "a.txt", text: "attached" }],
      providerConfigs: undefined, approval: { continues: "run_origin", turn: "goal-next", maxTurns: 10 },
    });
    expect(calls[0]!.body).toEqual({ continues: "run_origin", turn: "goal-next", maxTurns: 10 });
    expect(run.taskMeta.command).toBeUndefined();
    expect(await approvedRunIn("u1", "chat-1")).toEqual({ runId: "run_origin" });
  });
});

describe("codex OAuth", () => {
  it("passes the ChatGPT account id the data plane read from the token, never a token", async () => {
    fakePlane();
    const codex = cred("creds/user/codex");
    const run = await prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: { codex: { apiKey: "", facts: { account: "acct-1" }, model: "gpt-5.5", authType: "oauth_token", credential: codex } }, tokenScope: scope([codex]) });
    const standIn = run.providerConfigs!["codex"]!.apiKey;
    const claims = JSON.parse(Buffer.from(standIn.split(".")[1]!, "base64url").toString());
    expect(claims).toEqual({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" }, xyne_cref: credentialHandle(codex) });
  });

});

describe("reply streaming", () => {
  it("keeps the run's progress target and gives it only for the session's current run", async () => {
    fakePlane();
    const progress = progressTargetOf({ progressUrl: "http://claw-auth/claw/api/v1/internal/run-stream/st-1/progress", conversationId: "conv-1", agentSlug: "agent-a" });
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope(), progress });
    expect(await progressTargetFor("sess-1", "run_1")).toEqual({ url: "http://claw-auth/claw/api/v1/internal/run-stream/st-1/progress", conversationId: "conv-1", agentSlug: "agent-a", userId: "u1" });
    expect(await progressTargetFor("sess-1", "run_other")).toBeNull();
    expect(await progressTargetFor("sess-2", "run_1")).toBeNull();
    expect(progressTargetOf({ conversationId: "conv-1", agentSlug: "a" })).toBeUndefined();
  });

  it("posts each delta in order, in the runtime's old progress shape, to claw-auth's own callback as the run", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      posted.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    own.postOwnCallback.mockReset();
    own.postOwnCallback.mockImplementation(async (_run: unknown, _u: string, body: Record<string, unknown>) => {
      posted.push(body);
      return { ok: posted.length !== 2, status: posted.length === 2 ? 500 : 200, text: async () => "" };
    });
    const url = "http://claw-auth/claw/api/v1/internal/run-stream/st-1/progress";
    const delivered = await forwardReplyDeltas({ url, conversationId: "conv-1", userId: "u1", agentSlug: "agent-a" }, "sess-1", [
      { kind: "reasoning", partId: "1:0", text: "thinking" },
      { kind: "text", partId: "1:1", text: "Hello" },
    ]);
    expect(posted).toEqual([
      { sessionId: "sess-1", reasoningDelta: "thinking", partId: "1:0" },
      { sessionId: "sess-1", textDelta: "Hello", partId: "1:1" },
    ]);
    expect(own.postOwnCallback).toHaveBeenCalledWith({ sessionId: "sess-1", userId: "u1", agentSlug: "agent-a" }, url, posted[0], { timeoutMs: 15_000 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(delivered).toBe(false);
    // With no user stored for the run, nothing is posted: the progress routes act as the run.
    posted.length = 0;
    expect(await forwardReplyDeltas({ url }, "sess-1", [{ kind: "text", partId: "1:1", text: "Hello" }])).toBe(false);
    expect(posted).toEqual([]);
    // Only to configured internal origins: a run's progressUrl can't send it anywhere else.
    posted.length = 0;
    expect(await forwardReplyDeltas({ url: "http://169.254.169.254/x", userId: "u1" }, "sess-1", [{ kind: "text", partId: "1:1", text: "Hello" }])).toBe(false);
    expect(posted).toEqual([]);
  });
});

describe("what the user attached", () => {
  it("goes to runs/start as files; the run gets their names", async () => {
    fakePlane();
    const run = await prepareDataPlaneRun({
      sessionId: "s",
      scopeToken: "t",
      task: "x",
      context: undefined,
      providerConfigs: undefined,
      tokenScope: scope(),
      files: [{ name: "PROJ-1.md", text: "ticket body" }],
    });
    expect(calls[0]!.body["files"]).toEqual([{ name: "PROJ-1.md", text: "ticket body" }]);
    expect(run.files).toEqual(["PROJ-1.md"]);
    expect(JSON.stringify(run)).not.toContain("ticket body");
  });
});

describe("claude OAuth", () => {
  it("gives pi a stand-in it takes for a subscription token, carrying the reference, never the token", async () => {
    fakePlane();
    const token = "sk-ant-oat01-real-subscription-token";
    const claude = cred("creds/user/claude");
    const run = await prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: { claude: { apiKey: token, model: "claude-opus-4-8", authType: "oauth_token", credential: claude } }, tokenScope: scope([claude]) });
    const standIn = run.providerConfigs!["claude"]!.apiKey;
    expect(standIn).toBe(`sk-ant-oat01-xyne-${credentialHandle(claude)}`);
    expect(JSON.stringify(run)).not.toContain(token);
  });

  it("keeps a plain handle for an API key", async () => {
    fakePlane();
    const claude = cred("creds/user/claude");
    const run = await prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: { claude: { apiKey: "sk-ant-api03-key", model: "m", authType: "api_key", credential: claude } }, tokenScope: scope([claude]) });
    expect(run.providerConfigs!["claude"]!.apiKey).toBe(credentialHandle(claude));
  });
});

describe("addRunCredentials", () => {
  it("swaps in a token listing a callee's credentials, only when it adds some", async () => {
    fakePlane();
    const own = cred("creds/user/claude");
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", tokenScope: scope([own]), task: "x", context: undefined, providerConfigs: undefined });
    const calleeKey = { org: "org-a", user: "agent", agent: "agent-2", path: "creds/agent/codex" };
    const configs = await addRunCredentials("sess-1", { codex: { apiKey: "codex-bearer", model: "gpt", credential: calleeKey } });
    expect(configs).toEqual({ codex: { apiKey: credentialHandle(calleeKey), model: "gpt" } });
    const swap = calls.filter((c) => c.path === "/v1/runs/credentials");
    expect(swap).toEqual([expect.objectContaining({ headers: expect.objectContaining({ "x-claw-scope-token": "token-with-2-creds" }), body: { runId: "run_1" } })]);
    expect(JSON.parse(store.get("claw:data-plane-run:sess-1")!).token.creds).toEqual([own, calleeKey]);

    await addRunCredentials("sess-1", { codex: { apiKey: "codex-bearer", model: "gpt", credential: calleeKey } });
    expect(calls.filter((c) => c.path === "/v1/runs/credentials")).toHaveLength(1);
    await expect(addRunCredentials("no-run", undefined)).rejects.toMatchObject({ status: 409 });
  });
});

describe("the run's workspace (ws)", () => {
  it("stays on the run's token when it is minted again: the vault's seal-for-claim reads it there", async () => {
    fakePlane();
    const own = cred("creds/user/claude");
    await prepareDataPlaneRun({ sessionId: "sess-ws", scopeToken: "t", tokenScope: { ...scope([own]), workspaceId: "ws-1" }, task: "x", context: undefined, providerConfigs: undefined });
    expect(JSON.parse(store.get("claw:data-plane-run:sess-ws")!).token.workspaceId).toBe("ws-1");
    await listRunCredential("sess-ws", { org: "org-a", user: "u1", path: "creds/mcp/user/srv-github" });
    expect(calls.filter((c) => c.path === "/v1/runs/credentials").at(-1)!.headers["x-claw-scope-token"]).toBe("token-with-2-creds-in-ws-1");
    expect(JSON.parse(store.get("claw:data-plane-run:sess-ws")!).token.workspaceId).toBe("ws-1");
  });
});

describe("listRunCredential", () => {
  it("lists an MCP connection in the run's token once, and serializes concurrent additions", async () => {
    fakePlane();
    const own = cred("creds/user/claude");
    await prepareDataPlaneRun({ sessionId: "sess-2", scopeToken: "t", tokenScope: scope([own]), task: "x", context: undefined, providerConfigs: undefined });
    const github = { org: "org-a", user: "user-1", path: "creds/mcp/user/srv-github" };
    const grafana = { org: "org-a", user: "user-1", path: "creds/mcp/user/srv-grafana" };
    await Promise.all([listRunCredential("sess-2", github), listRunCredential("sess-2", grafana)]);
    expect(JSON.parse(store.get("claw:data-plane-run:sess-2")!).token.creds).toEqual(expect.arrayContaining([own, github, grafana]));
    const swaps = calls.filter((c) => c.path === "/v1/runs/credentials").length;
    await listRunCredential("sess-2", github);
    expect(calls.filter((c) => c.path === "/v1/runs/credentials")).toHaveLength(swaps);
    expect(store.has("claw:data-plane-run-lock:sess-2")).toBe(false);
    await expect(listRunCredential("no-run", github)).rejects.toMatchObject({ status: 409 });
  });
});

describe("connectors through the data plane", () => {
  it("sends each request to its route, for the acting person", async () => {
    const plane = await import("./data-plane.js");
    const { mcpExecutor } = await import("../mcp/executor.js");
    const replies: Record<string, unknown> = {
      "/v1/mcp/credentials/obtain": { ciphertext: "ct" },
      "/v1/mcp/grant/start": { flow: "f", url: "https://provider.test" },
      "/v1/mcp/grant/finish": { ciphertext: "ct" },
      "/v1/mcp/issued": { ok: true, result: { content: "no such channel", isError: true } },
      "/v1/mcp/sessions/close": { ok: true, closed: 2 },
    };
    const sent: Array<{ path: string; token: string | undefined; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      const path = new URL(url).pathname;
      sent.push({ path, token: init.headers["x-claw-scope-token"], body: JSON.parse(init.body) });
      return new Response(JSON.stringify(replies[path]), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const actor = { orgId: "org-a", userId: "u1" };
    const credential = { org: "org-a", user: "u1", path: "creds/mcp/user/srv" };
    const claim = { org: "org-a", sub: "u1", path: "creds/mcp/user/srv" };

    expect(await plane.obtainConnectorCredential(actor, credential, { serverType: "asana", httpTemplate: undefined, box: undefined, required: [], check: undefined })).toBe("ct");
    expect(await plane.startConnectorGrant(actor, credential, { serverType: "google", redirectUri: "https://claw/cb", state: "s" })).toEqual({ flow: "f", url: "https://provider.test" });
    expect(await plane.finishConnectorGrant(actor, credential, { serverType: "google", flow: "f", code: "c" })).toBe("ct");
    expect(await plane.closeMcpSessions({ scopedKeys: ["u1:slack"] })).toBe(2);
    // An agent's own run has no user row: its agent's org stands in.
    expect(await plane.connectionActor("agent", "org-a")).toEqual({ orgId: "org-a", userId: "agent" });
    const dispatch = { tool: "send" } as unknown as Parameters<ReturnType<typeof mcpExecutor>["callTool"]>[1];
    await expect(mcpExecutor().listTools("agent", dispatch, "org-a")).rejects.toThrow(/bad \/v1\/mcp\/issued reply/);

    expect(sent).toEqual([
      { path: "/v1/mcp/credentials/obtain", token: "scope-u1-1-creds", body: { credential: claim, serverType: "asana", required: [] } },
      { path: "/v1/mcp/grant/start", token: "scope-u1-1-creds", body: { credential: claim, serverType: "google", redirectUri: "https://claw/cb", state: "s" } },
      { path: "/v1/mcp/grant/finish", token: "scope-u1-1-creds", body: { credential: claim, serverType: "google", flow: "f", code: "c" } },
      { path: "/v1/mcp/sessions/close", token: undefined, body: { scopedKeys: ["u1:slack"] } },
      { path: "/v1/mcp/issued", token: "scope-agent-0-creds", body: { dispatch: { tool: "send", action: "list" } } },
    ]);
  });
});

describe("sealedTaskRefusal", () => {
  const refused = (status: number, reason: string) => new DataPlaneError(status, `data plane /v1/runs/start ${status}: ${reason}`, reason);

  it("names the data plane's refusals of a sealed turn", () => {
    expect(sealedTaskRefusal(refused(409, "intake-key-changed"))).toEqual({ status: 409, error: "intake-key-changed" });
    expect(sealedTaskRefusal(refused(403, "signature-wrong-task"))).toEqual({ status: 403, error: "task-seal-refused" });
    expect(sealedTaskRefusal(refused(403, "signature-wrong-intake-key"))).toEqual({ status: 403, error: "task-seal-refused" });
    expect(sealedTaskRefusal(refused(403, "signature-wrong-command"))).toEqual({ status: 403, error: "task-seal-refused" });
  });

  it("leaves every other refusal to its own answer", () => {
    expect(sealedTaskRefusal(refused(403, "device-signature-required"))).toBeUndefined();
    expect(sealedTaskRefusal(refused(503, "intake-not-configured"))).toBeUndefined();
    expect(sealedTaskRefusal(new Error("data plane /v1/runs/start 409: intake-key-changed"))).toBeUndefined();
  });
});

describe("the sandbox calls, as the data plane takes them", () => {
  const actor = { org: "org-a", user: "admin-1" };
  const passkey = { challenge: "VEVTVA", assertion: { id: "VEVTVA", clientDataJSON: "VEVTVA", authenticatorData: "VEVTVA", signature: "VEVTVA" } };
  /** The vault's summary of a generated environment (sandbox_profiles.rs `summary`). */
  const generated = {
    clawOrg: "org-a",
    key: "acme-web",
    generated: true,
    config: { template: "acme-web-workspace-template" },
    enabled: true,
    workspaceId: "ws-1",
    createdBy: "admin-1",
    updatedBy: "admin-1",
    createdAt: 1_797_000_000,
    updatedAt: 1_797_000_000,
    requestId: "req-1",
    requestedBy: "asker",
    approvedBy: "admin-1",
    approvedAt: 1_797_000_000,
    filesFingerprint: "f".repeat(64),
    settings: { repos: [{ repo: "github.com/acme/web", access: "rw" }], network: "package-sites" },
  };
  const answer = (reply: unknown, status = 200) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
        calls.push({ path: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
        return new Response(JSON.stringify(reply), { status, headers: { "content-type": "application/json" } });
      }),
    );

  it("sends an approval flat, with nothing else in it, under the approving admin's own scope token", async () => {
    answer({ created: true, key: "acme-web", requestId: "req-1", profile: generated });
    const approval = {
      settings: { environment: "acme-web", workspaceId: "ws-1", requestId: "req-1", repos: [{ repo: "github.com/acme/web", access: "rw" as const }], network: "none" as const },
      config: { template: "t" },
      files: { "a.yaml": "kind: x\n" },
      requestedBy: "asker",
    };
    await approveSandboxEnvironment({ actor, passkey, requestId: "req-1", ...approval, extra: "never sent" } as never);
    expect(calls).toEqual([{ path: "/v1/sandbox-env/approve", headers: expect.objectContaining({ "x-claw-scope-token": "scope-admin-1-0-creds" }), body: { actor, passkey, requestId: "req-1", ...approval } }]);
  });

  it("asks for the files by the request's id, with the passkey", async () => {
    answer({ key: "acme-web", files: { "a.yaml": "kind: x\n" }, filesFingerprint: "f".repeat(64) });
    expect(await sandboxEnvironmentFiles({ actor, passkey, requestId: "req-1" })).toEqual({ key: "acme-web", files: { "a.yaml": "kind: x\n" }, filesFingerprint: "f".repeat(64) });
    expect(calls.map((c) => [c.path, c.headers["x-claw-scope-token"], c.body])).toEqual([["/v1/sandbox-profiles/files", "scope-admin-1-0-creds", { actor, passkey, requestId: "req-1" }]]);
  });

  it("lists every row as the vault sums it up, a row that doesn't check by its key alone, and names itself as the reader", async () => {
    const { requestId: _r, requestedBy: _b, approvedBy: _a, approvedAt: _t, filesFingerprint: _f, settings: _s, ...plain } = generated;
    const offMark = { ...plain, key: "lotus", generated: false, config: {}, enabled: false, workspaceId: null };
    answer({ profiles: [generated, offMark, { clawOrg: "org-b", key: "broken", recordInvalid: true }] });
    const at = new Date(1_797_000_000_000);
    expect(await listSandboxProfiles()).toEqual([
      { ...generated, createdAt: at, updatedAt: at, approvedAt: at },
      { ...offMark, createdAt: at, updatedAt: at },
      { clawOrg: "org-b", key: "broken", recordInvalid: true },
    ]);
    expect(calls.map((c) => [c.path, c.headers["x-claw-scope-token"], c.body])).toEqual([["/v1/sandbox-profiles/list", "scope-claw-auth-0-creds", { actor: { org: "claw-auth", user: "claw-auth" } }]]);
  });

  it("refuses a list with a row that doesn't say whose it is", async () => {
    for (const clawOrg of [undefined, null, "", "org a", "a".repeat(65)]) {
      for (const row of [{ ...generated, clawOrg }, { clawOrg, key: "broken", recordInvalid: true }]) {
        answer({ profiles: [row] });
        await expect(listSandboxProfiles(), JSON.stringify(row)).rejects.toMatchObject({ status: 502 });
      }
    }
  });

  it("refuses a list with a generated row that lacks any part of its record", async () => {
    for (const field of ["requestId", "requestedBy", "approvedBy", "approvedAt", "filesFingerprint", "settings", "workspaceId"]) {
      answer({ profiles: [{ ...generated, [field]: field === "workspaceId" ? null : undefined }] });
      await expect(listSandboxProfiles(), field).rejects.toMatchObject({ status: 502 });
    }
  });

  it("sends a profile's change with exactly the fields the data plane takes, and leaves out what there is none of", async () => {
    answer({ key: "mine", requestId: "req-3", profile: {} });
    const edit = { key: "mine", baseHash: "a".repeat(64), config: { name: "Mine" }, requestedBy: "asker" };
    await editSandboxProfile({ actor, passkey, requestId: "req-3", ...edit, orgTokens: {}, create: true, workspaceId: "ws-1" } as never);
    await editSandboxProfile({ actor, passkey, requestId: "req-3", ...edit, orgTokens: { "github.com/acme": "0".repeat(64) } });
    expect(calls.map((c) => [c.path, c.headers["x-claw-scope-token"], c.body])).toEqual([
      ["/v1/sandbox-env/profile-edit", "scope-admin-1-0-creds", { actor, passkey, requestId: "req-3", ...edit }],
      ["/v1/sandbox-env/profile-edit", "scope-admin-1-0-creds", { actor, passkey, requestId: "req-3", ...edit, orgTokens: { "github.com/acme": "0".repeat(64) } }],
    ]);
  });

  it("switches and resets a profile with its key and the passkey, on, off and a reset alike, and takes no other profile's answer for it", async () => {
    answer({ key: "mine", enabled: false });
    expect(await setSandboxProfileEnabled({ actor, passkey, key: "mine", enabled: false })).toEqual({ key: "mine", enabled: false });
    for (const wrong of [{ key: "other", enabled: false }, { key: "mine", enabled: true }]) {
      answer(wrong);
      await expect(setSandboxProfileEnabled({ actor, passkey, key: "mine", enabled: false }), JSON.stringify(wrong)).rejects.toMatchObject({ status: 502 });
    }
    answer({ key: "mine", enabled: true });
    await setSandboxProfileEnabled({ actor, passkey, key: "mine", enabled: true });
    answer({ key: "mine" });
    await resetSandboxProfile({ actor, passkey, key: "mine" });
    answer({ key: "other" });
    await expect(resetSandboxProfile({ actor, passkey, key: "mine" })).rejects.toMatchObject({ status: 502 });
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ...Array<unknown>(3).fill(["/v1/sandbox-profiles/enabled", { actor, passkey, key: "mine", enabled: false }]),
      ["/v1/sandbox-profiles/enabled", { actor, passkey, key: "mine", enabled: true }],
      ...Array<unknown>(2).fill(["/v1/sandbox-profiles/reset", { actor, passkey, key: "mine" }]),
    ]);
  });

  it("sends each git org token call with exactly its own fields, under the acting person's scope token", async () => {
    const token = { box: testOrgTokenBox("one"), deviceSignature: "VEVTVA" };
    const content = JSON.stringify({ v: 2, box: token.box, sig: "VEVTVA.VEVTVA.VEVTVA" });
    const org = "git.example.net/acme";
    answer({ ok: true });
    await keepSandboxAsk({ actor, environment: "acme-web", requestId: "req-1", hash: "0".repeat(64), deviceSignature: "VEVTVA" });
    // an ask with its tokens, each one's three members and nothing else of what came with it
    const two = [{ org, ...token, extra: "TEST-ONLY" }, { org: "github.com/acme-org", ...token }];
    await keepSandboxAsk({ actor, environment: "acme-web", requestId: "req-3", hash: "1".repeat(64), deviceSignature: "VEVTVA", tokens: two });
    await keepSandboxAsk({ actor, environment: "acme-web", requestId: "req-4", hash: "1".repeat(64), deviceSignature: "VEVTVA", tokens: [] });
    await keepPendingOrgToken({ actor, environment: "acme-web", requestId: "req-1", org, ...token });
    await keepPendingOrgToken({ actor, environment: null, requestId: "req-2", org, ...token });
    answer({ dropped: 1 });
    expect(await dropPendingRequest({ actor, passkey, environment: "acme-web", requestId: "req-1" })).toBe(1);
    answer({ org, version: 2 });
    expect(await replaceSandboxOrgToken({ actor, passkey, requestId: "req-2", org })).toEqual({ org, version: 2 });
    answer({ org, file: "org-a.git.example.net.acme.kms", content, version: 2 });
    expect(await copySandboxOrgToken({ actor, passkey, org })).toEqual({ org, file: "org-a.git.example.net.acme.kms", content, version: 2 });
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ["/v1/sandbox-env/ask", { actor, environment: "acme-web", requestId: "req-1", hash: "0".repeat(64), deviceSignature: "VEVTVA" }],
      ["/v1/sandbox-env/ask", { actor, environment: "acme-web", requestId: "req-3", hash: "1".repeat(64), deviceSignature: "VEVTVA", tokens: [{ org, ...token }, { org: "github.com/acme-org", ...token }] }],
      ["/v1/sandbox-env/ask", { actor, environment: "acme-web", requestId: "req-4", hash: "1".repeat(64), deviceSignature: "VEVTVA" }],
      ["/v1/sandbox-env/org-token", { actor, environment: "acme-web", requestId: "req-1", org, ...token }],
      ["/v1/sandbox-env/org-token", { actor, requestId: "req-2", org, ...token }],
      ["/v1/sandbox-env/reject", { actor, passkey, environment: "acme-web", requestId: "req-1" }],
      ["/v1/sandbox-org-tokens/replace", { actor, passkey, requestId: "req-2", org }],
      ["/v1/sandbox-org-tokens/copy", { actor, passkey, org }],
    ]);
    expect(new Set(calls.map((c) => c.headers["x-claw-scope-token"]))).toEqual(new Set(["scope-admin-1-0-creds"]));
  });

  it("takes no answer about a git org token but its own: another org, another file name, or an org list it can't read", async () => {
    const org = "git.example.net/acme";
    const gatewayFile = { v: 2, box: testOrgTokenBox("one"), sig: "VEVTVA.VEVTVA.VEVTVA" };
    const content = JSON.stringify(gatewayFile);
    const copied = { org, file: "org-a.git.example.net.acme.kms", content, version: 2 };
    answer(copied);
    expect(await copySandboxOrgToken({ actor, passkey, org })).toEqual(copied);
    for (const wrong of [{ file: "org-a.git.example.net.other.kms" }, { file: "org-b.git.example.net.acme.kms" }, { file: "git.example.net.acme.kms" }, { file: "../org-a.git.example.net.acme.kms" }, { org: "git.example.net/other" }, { content: "VEVTVA==" }, { content: "" }, { content: gatewayFile }, { content: JSON.stringify({ ...gatewayFile, token: "VEVTVA" }) }, { content: JSON.stringify({ ...gatewayFile, v: 1 }) }, { content: JSON.stringify({ ...gatewayFile, box: "VEVTVA" }) }, { content: JSON.stringify({ ...gatewayFile, sig: "VEVTVA" }) }, { content: content + " ".repeat(8 * 1024) }]) {
      answer({ ...copied, ...wrong });
      await expect(copySandboxOrgToken({ actor, passkey, org }), JSON.stringify(wrong)).rejects.toMatchObject({ status: 502 });
    }
    answer({ org: "git.example.net/other", version: 2 });
    await expect(replaceSandboxOrgToken({ actor, passkey, requestId: "req-2", org })).rejects.toMatchObject({ status: 502 });
    const held = { org, version: 1, requestedBy: "asker", approvedBy: "admin-1", approvedAt: 1_797_000_000 };
    answer({ orgs: [held] });
    expect(await listSandboxOrgTokens({ actor, passkey })).toEqual([{ ...held, approvedAt: new Date(1_797_000_000_000) }]);
    // asked for the signed-in admin, with their passkey and under their own scope token: never by claw-auth itself, which is no org's admin
    expect(calls.at(-1)).toMatchObject({ path: "/v1/sandbox-org-tokens/list", body: { actor, passkey } });
    expect(Object.keys(calls.at(-1)!.body as object).sort()).toEqual(["actor", "passkey"]);
    expect(calls.at(-1)!.headers["x-claw-scope-token"]).toBe("scope-admin-1-0-creds");
    for (const wrong of [{}, { orgs: null }, { orgs: [{ ...held, org: "acme" }] }]) {
      answer(wrong);
      await expect(listSandboxOrgTokens({ actor, passkey }), JSON.stringify(wrong)).rejects.toMatchObject({ status: 502 });
    }
  });

  it("keeps the data plane's reason on a refusal", async () => {
    answer({ error: "self-approval: the person who asked for this environment can't approve it" }, 403);
    await expect(sandboxEnvironmentFiles({ actor, passkey, requestId: "req-1" })).rejects.toMatchObject({ status: 403, reason: expect.stringMatching(/^self-approval:/) });
  });
});
