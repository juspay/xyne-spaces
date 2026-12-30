import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";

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
vi.mock("../config.js", async () => ({
  CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), clawDataPlaneUrl: "http://plane", clawEncryptionUrl: "http://enc", selfUrl: "http://claw-auth", litellmBaseUrl: "http://litellm:4000", xorUrl: "https://xor.example/v1/decisions", xorApiKey: "xor-key", litellmApiKey: "platform-key", litellmAutomationApiKey: "automation-key", webhookHistoryWordLimit: 1500 },
}));
// The run's agent's bot in a workspace (lib/spaces-bot.ts), or null where it isn't added.
const botAuth = vi.hoisted(() => vi.fn(async (agentId: string, ws?: string | null) =>
  agentId === "agent-1" && (ws ?? "ws1") === "ws1" ? { token: "bot-jwt-secret", botUserId: "bot-me", appId: "app-1", workspaceId: "ws1" } : null));
vi.mock("./spaces-bot.js", () => ({ getAgentBotAuth: botAuth }));

const mint = vi.hoisted(() => vi.fn((s: { userId: string; creds?: unknown[] }) => `scope-${s.userId}-${s.creds?.length ?? 0}-creds`));
vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  MAX_RUN_CREDENTIALS: 64,
  runEncryptionScopeToken: (s: { creds: unknown[] }) => `token-with-${s.creds.length}-creds`,
  mintEncryptionScopeToken: mint,
  signedRequestScopeToken: () => "scope-signed",
}));

const { readNote, signNote } = await import("./session-note.js");

// A tiny in-memory claw-auth database for ensureText: equality wheres (and Json `equals`).
const rows: Record<string, Array<Record<string, unknown>>> = {};
const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
  Object.entries(where).every(([k, v]) => (k === "skill" ? true : v && typeof v === "object" && "equals" in v ? JSON.stringify(row[k]) === JSON.stringify((v as { equals: unknown }).equals) : row[k] === v));
const table = (name: string) => ({
  findFirst: async ({ where }: { where: Record<string, unknown> }) => {
    const r = (rows[name] ?? []).find((x) => matches(x, where));
    if (!r) return null;
    return name === "agent" ? { ...r, promptVersions: (rows["agentPromptVersion"] ?? []).filter((v) => v["agentId"] === r["id"]).map((v) => ({ ...v })) } : { ...r };
  },
  findUnique: async ({ where }: { where: Record<string, unknown> }) => ({ ...(rows[name] ?? []).find((x) => matches(x, where)) }),
  findMany: async ({ where }: { where: Record<string, unknown> }) => (rows[name] ?? []).filter((x) => matches(x, where)).map((x) => ({ ...x })),
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const hit = (rows[name] ?? []).filter((x) => matches(x, where));
    for (const x of hit) Object.assign(x, data);
    return { count: hit.length };
  },
  update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => Object.assign((rows[name] ?? []).find((x) => matches(x, where))!, data),
  create: async ({ data }: { data: Record<string, unknown> }) => {
    const r = { id: `${name}-${(rows[name] ??= []).length + 1}`, createdAt: new Date(0), ...data };
    rows[name]!.push(r);
    return r;
  },
});
const fakeDb = new Proxy({} as Record<string, unknown>, { get: (_t, k: string) => (k === "$transaction" ? (fn: (tx: unknown) => unknown) => fn(fakeDb) : table(k)) });
vi.mock("../db.js", () => ({ prisma: fakeDb, asSealedImport: (fn: () => unknown) => fn() }));

const { credentialHandle } = await import("./provider-credential-scope.js");
const { textTarget, openOwnToolCall, putText, copyText, deleteTexts, isTextOf, ensureText, addRunCredentials, listRunCredential, prepareDataPlaneRun, sealedTaskRefusal, sealedTitleOf, claimTicketFor, cancelDataPlaneRun, streamKeysForRun, isTransitRun, DataPlaneError, taskCommandName, progressTargetFor, progressTargetOf, executeSpacesCall, spacesBotCall, runStartText, approvedRunIn, sealHeld, runInputMarkers, askForBrowser, askTwinGate, judgePass, forgetConnectorAddress } = await import("./data-plane.js");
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
/** What the fake plane answers on /v1/texts/*. */
let onTexts: (path: string, body: Record<string, unknown>) => unknown = () => ({});

/** A data plane that mints ids and remembers what it was sent. */
/** The leading /command of a task the data plane filled (a job's or an agent's has no text here). */
let filledCommand: string | undefined;
const withFilledCommand = <T extends { facts: object }>(task: T): T => (filledCommand ? { ...task, facts: { ...task.facts, command: filledCommand } } : task);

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
          task: withFilledCommand(sealed((body["task"] as string | undefined) ?? (body["card"] ? "card click" : `goal turn ${String(body["turn"])}`))),
          ...(typeof body["context"] === "string" ? { context: sealed(body["context"]) } : {}),
          ...(files ? { files: files.map((f) => f.name) } : {}),
          ...(keys ? { streamKeys: keys.map((k) => ({ keyId: k.id, epk: "e", box: "b" })) } : {}),
          ...(body["title"] === true ? { title: { ref: "r_title", marker: "⟦ref:r_title⟧" } } : {}),
        });
      }
      if (path === "/v1/runs/title") return json({ made: titleMade });
      if (path === "/v1/runs/cancel" || path === "/v1/runs/credentials" || path === "/v1/connectors/forget-address") return json({ ok: true });
      if (path === "/v1/runs/reissue") return json({ runId: body["runId"], claimTicket: "ticket-2", expiresAt: 2 });
      if (path === "/v1/own-tools/open") return json({ params: { ...(body["params"] as object), description: "opened" } });
      if (path.startsWith("/v1/texts/")) return json(onTexts(path, body));
      if (path === "/v1/mcp/execute") return json({ result: { isError: true, httpStatus: 404, facts: { id: "t1" } } });
      if (path === "/v1/spaces/bot") return json({ status: 200, facts: { messageId: "m1" } });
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
const scope = (creds: Array<ReturnType<typeof cred>> = [], automation = false) => ({ sessionId: "s", orgId: "org-a", userId: "u1", agentId: "agent-1", creds, automation });

beforeEach(() => {
  calls = [];
  nextRef = 0;
  titleMade = true;
  store.clear();
});

afterEach(() => vi.unstubAllGlobals());

describe("prepareDataPlaneRun", () => {
  it("starts a message's run with the command its signature names", async () => {
    fakePlane();
    const signature = (claims: object) => `dev.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
    const start = (claims: object, extra = {}) =>
      prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", tokenScope: scope(), task: "Reply to message m", context: undefined, providerConfigs: undefined, approval: { deviceSignature: signature(claims), message: "m", ...extra } });
    const run = await start({ command: "/design" });
    expect(calls.at(-1)!.body).toMatchObject({ message: "m", command: "/design" });
    expect(run.taskMeta.command).toBe("/design");
    await start({});
    expect(calls.at(-1)!.body).not.toHaveProperty("command");
  });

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
    expect(readNote<any>("sealed:claw:data-plane-run:sess-1", store.get("sealed:claw:data-plane-run:sess-1"))).toEqual({ runId: "run_1", token: tokenScope, task: run.taskMeta, context: run.context?.marker });
    await expect(runInputMarkers("sess-1")).resolves.toEqual({ task: run.task.marker, context: run.context?.marker });
    await expect(runInputMarkers("none")).resolves.toBeUndefined();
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
    expect(readNote<any>("sealed:claw:data-plane-run:s", store.get("sealed:claw:data-plane-run:s")).token.automation).toBe(true);
  });

  it("refuses a run without a scope token, and surfaces data-plane failures", async () => {
    fakePlane();
    await expect(prepareDataPlaneRun({ sessionId: "s", scopeToken: undefined, task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() })).rejects.toBeInstanceOf(DataPlaneError);
    // The run grant opens the agent's own texts by its id: a token without one never starts.
    await expect(prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: { ...scope(), agentId: "" } })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
    fakePlane(401);
    await expect(prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() })).rejects.toMatchObject({ status: 401 });
  });
});

describe("runs/start spacesHistory", () => {
  beforeEach(() => {
    botAuth.mockClear();
    rows["agentSpacesInstall"] = [
      { workspaceId: "ws1", botUserId: "bot-me", agent: { slug: "me" } },
      { workspaceId: "ws1", botUserId: "bot-other", agent: { slug: "other" } },
      { workspaceId: "ws2", botUserId: "bot-far", agent: { slug: "far" } },
    ];
  });
  const start = (spacesHistory: unknown, extra: Record<string, unknown> = {}) =>
    prepareDataPlaneRun({ sessionId: "s", scopeToken: "t", tokenScope: scope(), task: "x", context: undefined, providerConfigs: undefined, spacesHistory: spacesHistory as never, ...extra });

  it.each([
    ["the agent isn't in the named workspace", { conversationId: "v1", workspaceId: "ws9" }, {}],
    ["a /goal continuation (it reads the run it continues)", { conversationId: "v1" }, { approval: { continues: "run_origin", turn: "goal-next", maxTurns: 10 } }],
    ["none asked", undefined, {}],
  ])("sends none when %s, and the run still starts", async (_c, history, extra) => {
    fakePlane();
    await start(history, extra);
    expect(calls[0]!.body).not.toHaveProperty("spacesHistory");
  });

  it("is read as the run's own agent's bot: its token, its bot excluded, the workspace's other agents labelled", async () => {
    fakePlane();
    const run = await start({ conversationId: "v1" });
    expect(botAuth).toHaveBeenCalledWith("agent-1", undefined);
    expect(calls[0]!.body["spacesHistory"]).toEqual({
      botToken: "bot-jwt-secret", conversationId: "v1", excludeUserId: "bot-me", agents: { "bot-other": "other" }, wordLimit: 1500,
    });
    // The bot token goes to the data plane only: never into the run, its record or the runtime.
    expect(JSON.stringify([run, [...store.values()]])).not.toContain("bot-jwt-secret");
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

describe("forgetConnectorAddress", () => {
  it("names the org and the connector, as claw-auth alone", async () => {
    calls = [];
    fakePlane();
    await forgetConnectorAddress("org-1", "acme-crm");
    expect(calls).toEqual([{
      path: "/v1/connectors/forget-address",
      headers: { "content-type": "application/json", "x-service-assertion": "xyne-claw-data-plane POST /v1/connectors/forget-address" },
      body: { org: "org-1", server: "acme-crm" },
    }]);
    fakePlane(503);
    await expect(forgetConnectorAddress("org-1", "acme-crm")).rejects.toMatchObject({ status: 503 });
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

describe("spacesBotCall", () => {
  const input = { agentId: "agent-1", token: "bot-tok", route: "chat/postMessage", manifest: "ENC:manifest", runId: "run_1" };
  it.each([
    { markers: false, body: { markdownText: "Queued" }, ops: ["encrypt"], runId: undefined },
    { markers: true, body: { markdownText: "⟦ref:r_000000000000000000000000⟧" }, ops: ["encrypt", "decrypt"], runId: "run_1" },
  ])("may decrypt and names the run only with markers ($markers)", async ({ markers, body, ops, runId }) => {
    fakePlane();
    rows["agent"] = [{ id: "agent-1", orgId: "org-a" }];
    expect(await spacesBotCall({ ...input, body, markers })).toEqual({ status: 200, facts: { messageId: "m1" } });
    expect(mint).toHaveBeenLastCalledWith(expect.objectContaining({ orgId: "org-a", userId: "agent", agentId: "agent-1", ops, ttlSeconds: 120 }));
    expect(calls[0]).toEqual({
      path: "/v1/spaces/bot",
      headers: expect.objectContaining({ "x-claw-scope-token": "scope-agent-0-creds" }),
      body: { bot: { token: "bot-tok" }, route: "chat/postMessage", body, manifest: "ENC:manifest", ...(runId ? { runId } : {}) },
    });
  });

  it("keeps the plane's reason on a refusal", async () => {
    fakePlane(409);
    rows["agent"] = [{ id: "agent-1", orgId: "org-a" }];
    await expect(spacesBotCall({ ...input, body: {}, markers: false })).rejects.toMatchObject({ status: 409, reason: "nope" });
  });
});

describe("cancelDataPlaneRun", () => {
  it("cancels the session's run; false when there is none or the data plane refuses", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    expect(await cancelDataPlaneRun("sess-1")).toBe(true);
    expect(calls.at(-1)).toMatchObject({ path: "/v1/runs/cancel", body: { runId: "run_1" } });
    expect(await cancelDataPlaneRun("unknown")).toBe(false);
    // With owners, only a run whose token names one of them.
    const sent = calls.length;
    expect(await cancelDataPlaneRun("sess-1", ["someone-else"])).toBe(false);
    expect(calls).toHaveLength(sent);
    expect(await cancelDataPlaneRun("sess-1", ["alias", scope().userId])).toBe(true);
    vi.unstubAllGlobals();
    fakePlane(500);
    expect(await cancelDataPlaneRun("sess-1")).toBe(false);
  });
});

describe("a stopped reply's words", () => {
  it("are kept per run at the stream's end, for the session and its retried result", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-1", scopeToken: "t", task: "x", context: undefined, providerConfigs: undefined, tokenScope: scope() });
    await markReplyStreaming("run_1");
    await endReplyStream("run_1", [{ kind: "text", partId: "2:0", text: "Half of a sen" }]);
    expect(JSON.stringify([...store.values()])).not.toContain("Half of a sen");
    expect(await takeUnfinished("sess-1")).toEqual([{ kind: "text", partId: "2:0", text: "Half of a sen" }]);
    expect(await takeUnfinished("sess-1")).toEqual([{ kind: "text", partId: "2:0", text: "Half of a sen" }]);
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
    expect(JSON.stringify([...store.values()])).not.toContain("laptop");
    // Said by the run's own record: it stays one when the browser's is gone.
    store.delete("sealed:claw-dp:transit:run_1");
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
    calls = [];
    await prepareDataPlaneRun({ sessionId: "s2", scopeToken: "t", tokenScope: convScope(), task: "hi", signedTask: "hi", makeTitle: true, context: undefined, providerConfigs: undefined, approval: { deviceSignature: "dev_1.p.s" } });
    expect(calls[0]!.body).toEqual({ task: "hi", title: true, deviceSignature: "dev_1.p.s" });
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

  it("a scheduled job's run takes the command from the task the data plane filled", async () => {
    fakePlane();
    filledCommand = "/design";
    try {
      const run = await prepareDataPlaneRun({
        sessionId: "s8", scopeToken: "t", tokenScope: convScope(), task: "⟦text:t_000000000000000000000001⟧",
        context: undefined, providerConfigs: undefined, approval: { delegation: { job: "job-1" } },
      });
      expect(run.taskMeta).toEqual({ ref: run.task.ref, facts: { chars: expect.any(Number), tokens: 1, empty: false }, command: "/design" });
    } finally {
      filledCommand = undefined;
    }
  });

  it("a run the agent owns starts with Spaces' note for it", async () => {
    fakePlane();
    await prepareDataPlaneRun({
      sessionId: "s-own", scopeToken: "t", tokenScope: convScope(), task: "triage", context: undefined, providerConfigs: undefined, approval: { spacesAgent: "spaces-note" },
    });
    expect(calls[0]!.body).toEqual({ task: "triage", spacesAgent: "spaces-note" });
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
    store.set("sealed:claw:approved-run:u1:chat-1", signNote("sealed:claw:approved-run:u1:chat-1", { runId: "run_origin" }));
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
    expect(readNote<any>("sealed:claw:data-plane-run:sess-1", store.get("sealed:claw:data-plane-run:sess-1")).token.creds).toEqual([own, calleeKey]);

    await addRunCredentials("sess-1", { codex: { apiKey: "codex-bearer", model: "gpt", credential: calleeKey } });
    expect(calls.filter((c) => c.path === "/v1/runs/credentials")).toHaveLength(1);
    await expect(addRunCredentials("no-run", undefined)).rejects.toMatchObject({ status: 409 });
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
    expect(readNote<any>("sealed:claw:data-plane-run:sess-2", store.get("sealed:claw:data-plane-run:sess-2")).token.creds).toEqual(expect.arrayContaining([own, github, grafana]));
    const swaps = calls.filter((c) => c.path === "/v1/runs/credentials").length;
    await listRunCredential("sess-2", github);
    expect(calls.filter((c) => c.path === "/v1/runs/credentials")).toHaveLength(swaps);
    expect(store.has("claw:data-plane-run-lock:sess-2")).toBe(false);
    await expect(listRunCredential("no-run", github)).rejects.toMatchObject({ status: 409 });
  });
});

describe("small model tasks and a pass's judge", () => {
  const answering = (reply: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ path: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
      return new Response(JSON.stringify(reply), { status: 200 });
    }));

  it("relays an ask as the browser sealed it, for the person and org named", async () => {
    answering({ epk: "e", items: {} });
    const ask = { task: "write-prompt" as const, input: { keyId: "ck_1", epk: "e", sealed: "s" }, key: { id: "bk_1", publicKey: "p" }, deviceSignature: "dev_1.p.s" };
    await askForBrowser({ userId: "user-1", orgId: "org-a" }, ask);
    expect(calls.map((c) => [c.path, c.body])).toEqual([["/v1/ask", { org: "org-a", user: "user-1", ...ask }]]);
  });

  it("judges a pass by its result's references, under a short scope of that run", async () => {
    fakePlane();
    const pass = { ...scope([]), conversationId: "conv-1" };
    await prepareDataPlaneRun({ sessionId: "pass-1", scopeToken: "t", tokenScope: pass, task: "x", context: undefined, providerConfigs: undefined });
    const refs = Array.from({ length: 60 }, (_, n) => `r_${n.toString(16).padStart(24, "0")}`);
    mint.mockClear();
    const judged = { answers: { fixtureErrors: { value: true, confidence: 0.9, unsure: false } }, unavailable: false };
    answering(judged);
    const result = `${refs.map((r) => `⟦ref:${r}⟧`).join(" ")}\n\nfooter words`;
    expect(await judgePass("pass-1", result, { kind: "ui-test" })).toEqual(judged);
    const call = calls.at(-1)!;
    expect([call.path, call.body]).toEqual(["/v1/judge", { runId: "run_1", result: refs.slice(-50), judge: { kind: "ui-test" } }]);
    expect(call.headers["x-claw-scope-token"]).toBeDefined();
    const { userId, orgId, agentId, conversationId } = pass;
    expect(mint).toHaveBeenCalledWith(expect.objectContaining({ userId, orgId, agentId, conversationId, ops: ["decrypt"] }));
    await expect(judgePass("no-run", result, { kind: "ui-test" })).rejects.toMatchObject({ status: 404 });
  });

  it("asks the twin's gate as the twin's owner, and keeps only its decision and markers", async () => {
    const answer = { respond: true, confidence: 0.8, reason: "⟦ref:a⟧", preview: "⟦ref:b⟧", records: "⟦ref:c⟧", trace: "⟦ref:d⟧" };
    answering({ ...answer, source: "llm" });
    const owner = { orgId: "org-a", userId: "u1", conversationId: "twin-memory" };
    const known = { channelName: "eng", patterns: ["p"], inThread: false };
    expect(await askTwinGate(owner, { content: "sealed", note: "signed" }, known)).toEqual(answer);
    answering({ ...answer, failed: true });
    expect(await askTwinGate(owner, { content: "sealed", note: "signed" }, known)).toEqual({ ...answer, failed: true });
    expect([calls.at(-1)!.path, calls.at(-1)!.body]).toEqual(["/v1/twin-gate", { content: "sealed", note: "signed", ...known }]);
    expect(mint).toHaveBeenCalledWith(expect.objectContaining({ ...owner, ops: ["encrypt", "decrypt"] }));
  });
});

describe("runTools", () => {
  it("says which server was busy, and only when the data plane does", async () => {
    fakePlane();
    await prepareDataPlaneRun({ sessionId: "sess-3", scopeToken: "t", tokenScope: scope([cred("creds/user/claude")]), task: "x", context: undefined, providerConfigs: undefined });
    const lists = [{ key: "github", error: "later", busy: true }, { key: "jenkins", error: "refused" }];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, lists }), { status: 200 })));
    const { runTools } = await import("./data-plane.js");
    const entries = lists.map(({ key }) => ({
      key,
      credential: { org: "org-a", user: "user-1", path: `creds/mcp/user/srv-${key}` },
      connector: { serverType: key },
      session: { key: `u1:${key}`, serverType: key, fingerprint: "" },
    }));
    expect(Object.fromEntries(await runTools("sess-3", entries as never))).toEqual({
      github: { error: "later", busy: true },
      jenkins: { error: "refused" },
    });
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
    const box = { keyId: "k", epk: "e", sealed: "s", deviceSignature: "sig" };

    expect(await plane.obtainConnectorCredential(actor, credential, { serverType: "asana", httpTemplate: undefined, box, required: [], check: undefined })).toBe("ct");
    expect(await plane.startConnectorGrant(actor, credential, { serverType: "google", redirectUri: "https://claw/cb", state: "s", deviceSignature: "proof" })).toEqual({ flow: "f", url: "https://provider.test" });
    expect(await plane.finishConnectorGrant(actor, credential, { serverType: "google", flow: "f", code: "c" })).toBe("ct");
    expect(await plane.closeMcpSessions({ scopedKeys: ["u1:slack"] })).toBe(2);
    // An agent's own run has no user row: its agent's org stands in.
    expect(await plane.connectionActor("agent", "org-a")).toEqual({ orgId: "org-a", userId: "agent" });
    const dispatch = { tool: "send" } as unknown as Parameters<ReturnType<typeof mcpExecutor>["callTool"]>[1];
    await expect(mcpExecutor().listTools("agent", dispatch, "org-a")).rejects.toThrow(/bad \/v1\/mcp\/issued reply/);

    expect(sent).toEqual([
      { path: "/v1/mcp/credentials/obtain", token: "scope-u1-1-creds", body: { credential: claim, serverType: "asana", box, required: [] } },
      { path: "/v1/mcp/grant/start", token: "scope-u1-1-creds", body: { credential: claim, serverType: "google", redirectUri: "https://claw/cb", state: "s", deviceSignature: "proof" } },
      { path: "/v1/mcp/grant/finish", token: "scope-u1-1-creds", body: { credential: claim, serverType: "google", flow: "f", code: "c" } },
      { path: "/v1/mcp/sessions/close", token: undefined, body: { scopedKeys: ["u1:slack"] } },
      { path: "/v1/mcp/issued", token: "scope-agent-0-creds", body: { dispatch: { tool: "send", action: "list" } } },
    ]);
  });
});

describe("a call that takes long to answer", () => {
  it("waits past undici's own limit for a reply's headers, up to the call's timeout", async () => {
    const { createServer } = await import("node:http");
    const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import("undici");
    const server = createServer((_req, res) => void setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end('{"closed":2}'), 1_500));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const [before, send] = [getGlobalDispatcher(), globalThis.fetch];
    setGlobalDispatcher(new Agent({ headersTimeout: 100 }));
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => send(url.replace("http://plane", `http://127.0.0.1:${port}`), init));
    try {
      const { closeMcpSessions } = await import("./data-plane.js");
      expect(await closeMcpSessions({ scopedKeys: ["u1:slack"] })).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      setGlobalDispatcher(before);
      server.close();
    }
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

describe("textTarget", () => {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
  it.each([
    ["agent-prompt", { orgId: "o1", agentId: "a1" }, "agents/a1/prompt", { org: "o1", user: "agent", agent: "a1" }],
    ["prompt-note", { orgId: "o1", agentId: "a1", version: 4 }, "agents/a1/note/4", { org: "o1", user: "agent", agent: "a1" }],
    ["subagent-prompt", { orgId: "o1", subagentId: "s1" }, "subagent_definitions/s1/prompt", { org: "o1", user: "subagent", agent: "s1" }],
    ["subagent-samples", { orgId: "o1", subagentId: "s1" }, "subagent_definitions/s1/samples", { org: "o1", user: "subagent", agent: "s1" }],
    ["subagent-eval", { orgId: "o1", subagentId: "s1" }, "subagent_definitions/s1/eval", { org: "o1", user: "subagent", agent: "s1" }],
    ["skill-body", { orgId: "o1", skillId: "k1" }, "skills/k1/body", { org: "o1", user: "org" }],
    ["skill-file", { orgId: "o1", skillId: "k1", relativePath: "docs/a b.md" }, `skills/k1/files/${sha("docs/a b.md")}`, { org: "o1", user: "org" }],
    ["user-instructions", { orgId: "o1", userId: "u1", agentSlug: "daily-brief" }, "user_agent_instructions/u1/daily-brief", { org: "o1", user: "u1" }],
    ["user-instructions", { orgId: "o1", userId: "u1", agentSlug: "helper", agentId: "a1" }, "user_agent_instructions/u1/helper", { org: "o1", user: "u1", agent: "a1" }],
    ["project-instructions", { orgId: "o1", projectId: "p1", ownerUserId: "u1" }, "chat_projects/p1", { org: "o1", user: "u1" }],
    // A person's memory file is the person's, whatever agent it is for (no agent row needed).
    ["memory-file", { orgId: "o1", agentSlug: "digital-twin", userId: "u1", name: "people.md" }, "agent_memory_files/digital-twin/u1/people.md", { org: "o1", user: "u1" }],
    ["memory-file", { orgId: "o1", agentSlug: "helper", userId: null, name: "usage-patterns.md", agentId: "a1" }, "agent_memory_files/helper/-/usage-patterns.md", { org: "o1", user: "agent", agent: "a1" }],
    ["loop-instruction", { orgId: "o1", commandId: "l1" }, "loop_command_definitions/l1/instruction", { org: "o1", user: "org" }],
    ["loop-judge", { orgId: "o1", commandId: "l1" }, "loop_command_definitions/l1/judge", { org: "o1", user: "org" }],
    ["draft", { orgId: "o1", requestId: "r1", requesterId: "u1" }, "agent_requests/r1", { org: "o1", user: "u1" }],
    ["request-note", { orgId: "o1", requestId: "r1" }, "agent_requests/r1/note", { org: "o1", user: "org" }],
    ["agent-setting", { orgId: "o1", agentId: "a1", key: "trigger.t1" }, "agents/a1/setting/trigger.t1", { org: "o1", user: "agent", agent: "a1" }],
    ["design-system", { orgId: "o1", designSystemId: "d1" }, "design_systems/d1/design", { org: "o1", user: "org" }],
    ["design-tokens", { orgId: "o1", designSystemId: "d1" }, "design_systems/d1/tokens", { org: "o1", user: "org" }],
    ["connector-note", { orgId: "o1", serverId: "s1" }, "custom_connectors/s1/note", { org: "o1", user: "org" }],
    ["delegation-reason", { orgId: "o1", callerAgentId: "a1", calleeAgentId: "a2" }, "agent_delegation_grants/a1/a2/reason", { org: "o1", user: "org" }],
    ["schedule-task", { orgId: "o1", jobId: "j1", userId: "u1" }, "scheduled_jobs/j1/task", { org: "o1", user: "u1" }],
    ["schedule-context", { orgId: "o1", jobId: "j1", userId: "u1" }, "scheduled_jobs/j1/context", { org: "o1", user: "u1" }],
    ["schedule-label", { orgId: "o1", jobId: "j1", userId: "u1" }, "scheduled_jobs/j1/label", { org: "o1", user: "u1" }],
    ["rating-comment", { orgId: "o1", agentId: "a1", userId: "u1", runId: "run1" }, "agents/a1/rating/u1/run1", { org: "o1", user: "agent", agent: "a1" }],
  ] as const)("%s → %s", (kind, row, slot, owner) => {
    expect(textTarget(kind, row as never)).toEqual({ kind, slot, owner });
  });

  it.each([
    ["a slot part with a slash", "agent-prompt", { orgId: "o1", agentId: "a1/../a2" }],
    ["a dot-dot part", "skill-body", { orgId: "o1", skillId: ".." }],
    ["a bad org", "skill-body", { orgId: "o 1", skillId: "k1" }],
    ["a shared memory file without its agent", "memory-file", { orgId: "o1", agentSlug: "helper", userId: null, name: "x.md" }],
    ["a note for version 0", "prompt-note", { orgId: "o1", agentId: "a1", version: 0 }],
  ] as const)("refuses %s", (_name, kind, row) => {
    expect(() => textTarget(kind, row as never)).toThrow();
  });
});

describe("texts client", () => {
  const actor = { orgId: "o1", userId: "u1" };
  const target = { kind: "skill-body" as const, slot: "skills/k1/body", owner: { org: "o1", user: "org" } };
  const put = { id: "t_000000000000000000000001", version: 2, active: true, marker: "⟦text:t_000000000000000000000001⟧", versionMarker: "⟦text:t_000000000000000000000001@2⟧", facts: { chars: 3, tokens: 1, empty: false }, changed: true };

  it("sends a browser box as it came, a server text with its reason, and leaves out what isn't set", async () => {
    fakePlane();
    onTexts = () => put;
    const box = { keyId: "intake-1", epk: "e", sealed: "s" };
    expect(await putText(actor, { target, source: { box, deviceSignature: "d.s.g" }, base: 1 })).toEqual(put);
    await putText(actor, { target, id: put.id, source: { plain: "body", reason: "skill-import" }, ifChanged: false });
    expect(calls.map((c) => [c.path, c.body, c.headers["x-claw-scope-token"]])).toEqual([
      ["/v1/texts/put", { target, box, deviceSignature: "d.s.g", base: 1 }, "scope-u1-0-creds"],
      ["/v1/texts/put", { target, id: put.id, plain: "body", reason: "skill-import" }, "scope-u1-0-creds"],
    ]);
  });

  it("copies with a server reason, deletes nothing without a call, and keeps the plane's refusal", async () => {
    fakePlane();
    onTexts = () => put;
    await copyText(actor, { from: "t_000000000000000000000009@3", to: target, reason: "clone" });
    expect(await deleteTexts(actor, [])).toBe(0);
    expect(calls).toEqual([expect.objectContaining({ path: "/v1/texts/copy", body: { from: "t_000000000000000000000009@3", to: target, reason: "clone" } })]);
    fakePlane(403);
    await expect(putText(actor, { target, source: { plain: "x", reason: "seed" } })).rejects.toMatchObject({ status: 403 });
  });

  it("sends a signed deletion as it was signed, and the texts it doesn't name on their own", async () => {
    fakePlane();
    onTexts = () => ({ deleted: 1 });
    const [t1, t2, other] = ["1", "2", "3"].map((n) => `t_${n.repeat(24)}`) as [string, string, string];
    const signed = (id: string) => ({ texts: [{ id, kind: "agent-setting", slot: "agents/a1/setting/designSystem", version: 2 }], deviceSignature: "d.s.g" });
    await deleteTexts(actor, [t1, t2], signed(t1));
    expect(calls.map((c) => [c.path, c.body])).toEqual([["/v1/texts/delete", signed(t1)], ["/v1/texts/delete", { ids: [t2] }]]);
    calls.length = 0;
    // One that names a text the save doesn't drop is left out.
    await deleteTexts(actor, [t1], signed(other));
    expect(calls.map((c) => c.body)).toEqual([{ ids: [t1] }]);
  });
});

describe("a call to one of our own write tools", () => {
  const owner = { orgId: "o1", userId: "u1", agentId: "ag-1", conversationId: "conv-1" };
  const sealed = `sealed:r_${"a".repeat(24)}`;

  it("is opened under a scope that only opens its conversation", async () => {
    fakePlane();
    const approved = { tool: "update-agent", params: { slug: "s", description: sealed }, deviceSignature: "d.s.g", conversation: "conv-1", agent: "helper" };
    expect(await openOwnToolCall(owner, approved)).toEqual({ slug: "s", description: "opened" });
    expect(calls).toEqual([expect.objectContaining({ path: "/v1/own-tools/open", body: approved })]);
    expect(mint).toHaveBeenLastCalledWith(expect.objectContaining({ ...owner, ops: ["decrypt"] }));
  });

  it("puts its prompt with what was signed, and the conversation its texts are from", async () => {
    fakePlane();
    onTexts = () => ({ id: "t_000000000000000000000001", version: 1, active: true, marker: "⟦text:t_000000000000000000000001⟧", versionMarker: "⟦text:t_000000000000000000000001@1⟧", facts: { chars: 3, tokens: 1, empty: false }, changed: true });
    const target = textTarget("agent-prompt", { orgId: "o1", agentId: "ag-2" });
    const approval = { params: { slug: "s", systemPrompt: sealed }, deviceSignature: "d.s.g", conversation: "conv-1", agent: "helper" };
    const put = (madeIn?: typeof owner) => putText({ orgId: "o1", userId: "u1" }, { target, source: { plain: "opened", reason: "agent-tool-approved", approval: { ...approval, madeIn } } });
    await put(owner);
    await put();
    expect(calls.map((c) => c.body)).toEqual([
      { target, plain: "opened", reason: "agent-tool-approved", approval: { ...approval, conversationToken: "scope-u1-0-creds" } },
      { target, plain: "opened", reason: "agent-tool-approved", approval },
    ]);
  });

  it("puts a drafted prompt with the conversation it was written in", async () => {
    fakePlane();
    onTexts = () => ({ id: "t_000000000000000000000001", version: 1, active: true, marker: "⟦text:t_000000000000000000000001⟧", versionMarker: "⟦text:t_000000000000000000000001@1⟧", facts: { chars: 3, tokens: 1, empty: false }, changed: true });
    const target = textTarget("draft", { orgId: "o1", requestId: "req-1", requesterId: "u1" } as never);
    await putText({ orgId: "o1", userId: "u1" }, { target, source: { call: { tool: "create-agent", systemPrompt: sealed, owner } } });
    await expect(putText({ orgId: "o1", userId: "u1" }, { target, source: { call: { tool: "create-agent", systemPrompt: sealed, owner: undefined } } })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ target, call: { tool: "create-agent", systemPrompt: sealed, conversationToken: "scope-u1-0-creds" } });
  });
});

describe("isTextOf", () => {
  const actor = { orgId: "o1", userId: "u1" };
  const target = textTarget("memory-file", { orgId: "o1", agentSlug: "helper", userId: "u1", name: "notes.md" });
  const ask = () => isTextOf(actor, "t_1", target);

  it("is true only for the text of the target's own kind and slot", async () => {
    fakePlane();
    onTexts = () => ({ kind: target.kind, slot: target.slot, versions: [] });
    expect(await ask()).toBe(true);
    expect(calls.at(-1)).toMatchObject({ path: "/v1/texts/versions", body: { id: "t_1" } });
    onTexts = () => ({ kind: target.kind, slot: "agent_memory_files/helper/u1/other.md", versions: [] });
    expect(await ask()).toBe(false);
    onTexts = () => ({ kind: "agent-prompt", slot: target.slot, versions: [] });
    expect(await ask()).toBe(false);
  });

  it("is false for a text the actor may not read or that isn't there, and throws when the data plane can't say", async () => {
    for (const status of [403, 404]) {
      fakePlane(status);
      expect(await ask()).toBe(false);
    }
    fakePlane(503);
    await expect(ask()).rejects.toMatchObject({ status: 503 });
    fakePlane();
    onTexts = () => ({ versions: [] });
    await expect(ask()).rejects.toBeInstanceOf(DataPlaneError);
  });
});

describe("sealHeld", () => {
  it("seals claw-auth's held text for the row's owner, encrypt only, with its reason; empty and markers stay", async () => {
    calls.length = 0;
    fakePlane();
    const out = await sealHeld({ orgId: "o1", userId: "u1", agentId: "a1", conversationId: "c1" }, ["great answer", "", "⟦ref:r_000000000000000000000009⟧"], "rating");
    expect(out).toEqual([expect.stringMatching(/^⟦ref:r_\d{24}⟧$/), "", "⟦ref:r_000000000000000000000009⟧"]);
    expect(calls).toEqual([expect.objectContaining({ path: "/v1/refs/seal", body: { items: [{ text: "great answer" }], reason: "rating" } })]);
    expect(mint).toHaveBeenLastCalledWith(expect.objectContaining({ orgId: "o1", userId: "u1", agentId: "a1", conversationId: "c1", ops: ["encrypt"] }));
    expect(await sealHeld({ orgId: "o1", userId: "u1" }, [""], "rating")).toEqual([""]);
    expect(calls).toHaveLength(1);
  });
});

describe("ensureText", () => {
  const ids = (n: number) => `t_${String(n).padStart(24, "0")}`;
  /** A plane whose import mints an id per item and remembers what it got. */
  function importingPlane(beforeReply: () => void = () => {}) {
    fakePlane();
    let n = 0;
    onTexts = (path, body) => {
      if (path !== "/v1/texts/import") return {};
      beforeReply();
      const items = body["items"] as Array<{ target: { slot: string }; versions: Array<{ version: number }> }>;
      return { items: items.map((it) => ({ slot: it.target.slot, id: ids(++n), marker: `⟦text:${ids(n)}⟧`, versions: it.versions.map((v) => v.version), existed: false })) };
    };
  }
  beforeEach(() => {
    for (const k of Object.keys(rows)) delete rows[k];
  });

  it("imports an agent's prompt history with its numbers and notes, then stores version markers", async () => {
    rows["agent"] = [{ id: "a1", orgId: "o1", systemPrompt: "prompt two", activePromptVersion: 2 }];
    rows["agentPromptVersion"] = [
      { id: "v1", agentId: "a1", version: 1, systemPrompt: "prompt one", note: null, createdAt: new Date("2026-01-01T00:00:00Z") },
      { id: "v2", agentId: "a1", version: 2, systemPrompt: "prompt two", note: "tightened", createdAt: new Date("2026-02-01T00:00:00Z") },
    ];
    importingPlane();
    expect(await ensureText("agent-prompt", { orgId: "o1", agentId: "a1" })).toEqual({ id: ids(1), version: 2 });
    const sent = calls[0]!;
    expect(sent.headers["x-claw-scope-token"]).toBe("scope-agent-0-creds");
    expect(sent.body).toEqual({
      items: [
        { target: { kind: "agent-prompt", slot: "agents/a1/prompt", owner: { org: "o1", user: "agent", agent: "a1" } }, versions: [{ version: 1, text: "prompt one", createdAt: "2026-01-01T00:00:00.000Z" }, { version: 2, text: "prompt two", createdAt: "2026-02-01T00:00:00.000Z" }], active: 2 },
        { target: { kind: "prompt-note", slot: "agents/a1/note/2", owner: { org: "o1", user: "agent", agent: "a1" } }, versions: [{ version: 1, text: "tightened", createdAt: "2026-02-01T00:00:00.000Z" }], active: 1 },
      ],
    });
    expect(rows["agent"]![0]).toMatchObject({ systemPrompt: `⟦text:${ids(1)}⟧`, activePromptVersion: 2, activePromptVersionId: "v2" });
    expect(rows["agentPromptVersion"]!.map((v) => [v["systemPrompt"], v["note"]])).toEqual([[`⟦text:${ids(1)}@1⟧`, null], [`⟦text:${ids(1)}@2⟧`, `⟦text:${ids(2)}⟧`]]);
    // Now a marker: no second import, and the note is found by its version.
    expect(await ensureText("prompt-note", { orgId: "o1", agentId: "a1", version: 2 })).toEqual({ id: ids(2) });
    expect(calls).toHaveLength(1);
  });

  it("adds a prompt no version row holds as the next version, with its row", async () => {
    rows["agent"] = [{ id: "a1", orgId: "o1", systemPrompt: "edited by hand", activePromptVersion: 1 }];
    rows["agentPromptVersion"] = [{ id: "v1", agentId: "a1", version: 1, systemPrompt: "first", note: null, createdAt: new Date(0) }];
    importingPlane();
    expect(await ensureText("agent-prompt", { orgId: "o1", agentId: "a1" })).toEqual({ id: ids(1), version: 2 });
    expect(rows["agentPromptVersion"]![1]).toMatchObject({ agentId: "a1", version: 2, systemPrompt: `⟦text:${ids(1)}@2⟧` });
    expect(rows["agent"]![0]).toMatchObject({ activePromptVersion: 2, activePromptVersionId: rows["agentPromptVersion"]![1]!["id"] });
  });

  it("imports a person's text under that person, and an org's under the server", async () => {
    rows["agentMemoryFile"] = [{ id: "f1", orgId: "o1", agentSlug: "digital-twin", userId: "u1", name: "people.md", content: "Ann leads infra" }];
    rows["skill"] = [{ id: "k1", orgId: "o1", content: "# skill" }];
    importingPlane();
    await ensureText("memory-file", { orgId: "o1", agentSlug: "digital-twin", userId: "u1", name: "people.md" });
    await ensureText("skill-body", { orgId: "o1", skillId: "k1" });
    expect(calls.map((c) => c.headers["x-claw-scope-token"])).toEqual(["scope-u1-0-creds", "scope-agent-0-creds"]);
    expect([rows["agentMemoryFile"]![0]!["content"], rows["skill"]![0]!["content"]]).toEqual([`⟦text:${ids(1)}⟧`, `⟦text:${ids(2)}⟧`]);
  });

  it("imports a Json column as its JSON and stores a JSON string marker", async () => {
    rows["subagentDefinition"] = [{ id: "s1", orgId: "o1", samples: [{ q: "is it red?", a: true }] }];
    importingPlane();
    await ensureText("subagent-samples", { orgId: "o1", subagentId: "s1" });
    expect((calls[0]!.body["items"] as Array<{ versions: unknown }>)[0]!.versions).toEqual([{ version: 1, text: '[{"q":"is it red?","a":true}]' }]);
    expect(rows["subagentDefinition"]![0]!["samples"]).toBe(`⟦text:${ids(1)}⟧`);
  });

  it("imports a loop command's texts with the snapshots' history and rewrites the snapshots; steps' args stay plain", async () => {
    rows["loopCommandDefinition"] = [{ id: "l1", orgId: "o1", instruction: "do it twice", judgeQuestion: null, steps: [{ command: "/a", args: "x" }], version: 2 }];
    rows["loopCommandVersion"] = [
      { id: "lv1", commandId: "l1", version: 1, createdAt: new Date(0), snapshot: { template: "t", instruction: "do it", judgeQuestion: "done?", steps: [{ command: "/a", args: "" }] } },
      { id: "lv2", commandId: "l1", version: 2, createdAt: new Date(0), snapshot: { template: "t", instruction: "do it twice", judgeQuestion: null, steps: [{ command: "/a", args: "x" }] } },
    ];
    importingPlane();
    expect(await ensureText("loop-judge", { orgId: "o1", commandId: "l1" })).toEqual({ id: ids(2), version: 1 });
    const items = calls[0]!.body["items"] as Array<{ target: { slot: string }; versions: Array<{ version: number }>; active: number }>;
    expect(items.map((i) => [i.target.slot, i.versions.map((v) => v.version), i.active])).toEqual([
      ["loop_command_definitions/l1/instruction", [1, 2], 2],
      ["loop_command_definitions/l1/judge", [1], 1],
    ]);
    expect(rows["loopCommandDefinition"]![0]).toMatchObject({ instruction: `⟦text:${ids(1)}⟧`, judgeQuestion: null, steps: [{ command: "/a", args: "x" }] });
    expect(rows["loopCommandVersion"]!.map((v) => v["snapshot"])).toEqual([
      { template: "t", instruction: `⟦text:${ids(1)}@1⟧`, judgeQuestion: `⟦text:${ids(2)}@1⟧`, steps: [{ command: "/a", args: "" }] },
      { template: "t", instruction: `⟦text:${ids(1)}@2⟧`, judgeQuestion: null, steps: [{ command: "/a", args: "x" }] },
    ]);
  });

  it("finds a job's text and a request's note by the marker their column holds, and nothing in an empty one", async () => {
    rows["scheduledJob"] = [{ id: "j1", orgId: "o1", task: `⟦text:${ids(1)}⟧`, context: null, label: "" }];
    rows["agentRequest"] = [{ id: "r1", orgId: "o1", reviewNote: null }];
    importingPlane();
    expect(await ensureText("schedule-task", { orgId: "o1", jobId: "j1", userId: "u1" })).toEqual({ id: ids(1) });
    expect(await ensureText("schedule-context", { orgId: "o1", jobId: "j1", userId: "u1" })).toBeUndefined();
    expect(await ensureText("schedule-label", { orgId: "o1", jobId: "j1", userId: "u1" })).toBeUndefined();
    expect(await ensureText("request-note", { orgId: "o1", requestId: "r1" })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("leaves an empty column and a missing row alone, and gives up when the row keeps changing", async () => {
    rows["chatProject"] = [{ id: "p1", orgId: "o1", instructions: "" }];
    rows["skill"] = [{ id: "k1", orgId: "o1", content: "v1" }];
    importingPlane(() => void (rows["skill"]![0]!["content"] = `edited ${calls.length}`));
    expect(await ensureText("project-instructions", { orgId: "o1", projectId: "p1", ownerUserId: "u1" })).toBeUndefined();
    expect(await ensureText("skill-body", { orgId: "o1", skillId: "gone" })).toBeUndefined();
    expect(calls).toHaveLength(0);
    await expect(ensureText("skill-body", { orgId: "o1", skillId: "k1" })).rejects.toMatchObject({ status: 409, reason: "text-changed" });
    expect(calls).toHaveLength(2);
    expect(rows["skill"]![0]!["content"]).toBe("edited 2");
  });
});
