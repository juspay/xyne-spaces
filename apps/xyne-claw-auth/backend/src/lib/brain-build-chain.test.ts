import { beforeEach, describe, expect, it, vi } from "vitest";

// The end of a brain build run, and the next batch (lib/brain-card.ts brainBuildRunEnded).

const store = vi.hoisted(() => new Map<string, string>());
const spaces = vi.hoisted(() => ({ answer: { stopped: false, waiting: 5, lastBatchFailed: false } as Record<string, unknown>, status: 200 }));
const ended = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const runs = vi.hoisted(() => [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>);
const tokens = vi.hoisted(() => new Map<string, string>());
/** Each session stored: its id, its text, and whether its run had started. */
const sessions = vi.hoisted(() => [] as Array<{ id: string; task: string | undefined; started: boolean }>);
/** What each card draw showed, and what happens while a run is being started. */
const drawn = vi.hoisted(() => [] as string[]);
const hooks = vi.hoisted(() => ({ duringStart: undefined as undefined | (() => Promise<void>), startError: undefined as string | undefined, sessionError: false, beforeTake: undefined as undefined | (() => void), beforeDraw: undefined as undefined | (() => void) }));
const reconcile = vi.hoisted(() => ({ calls: 0, answer: { stopped: 1, cleaned: 0, queued: 0, hadRunningRows: true } }));
const watchdogs = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../config.js", async () => ({
  CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), brainIngestEnabled: true, spacesInternalUrl: "http://spaces.local", runRecoveryTimeoutMs: 600_000, runRecoveryBackoffMs: 5_000 },
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
        return "OK";
      },
      del: async (k: string) => (store.delete(k) ? 1 : 0),
      // TAKE_IF_SAME and REPLACE_IF_SAME (brain-card.ts): only if the record is still the one read.
      eval: async (script: string, _n: number, key: string, read: string, next?: string) => {
        hooks.beforeTake?.();
        expect(script).toMatch(/^if redis\.call\('get', KEYS\[1\]\) == ARGV\[1\] then .* end return 0$/);
        if (store.get(key) !== read) return 0;
        if (next === undefined) store.delete(key);
        else store.set(key, next);
        return 1;
      },
    }),
  },
}));

vi.mock("../db.js", () => ({
  prisma: { agentSpacesInstall: { findFirst: async () => ({ agent: { id: "a-1", slug: "brain-builder", orgId: "o-1", name: "Brain", spacesAppId: "app", config: {} } }) } },
}));
vi.mock("./spaces-bot.js", () => ({
  getAgentBotAuth: async () => {
    hooks.beforeDraw?.();
    return { botUserId: "bot" };
  },
}));
vi.mock("../surfaces/spaces/client.js", () => ({
  spacesAppFetch: async () => ({}),
  spacesBot: async (_route: string, { body }: { body: { flowJSON?: { components: Array<{ props: { text?: string; content?: string } }> } } }) => {
    drawn.push(JSON.stringify(body.flowJSON ?? {}));
    return {};
  },
}));
vi.mock("../routes/mcp.js", () => ({ signAction: () => "sig", verifyActionSignature: () => true }));
vi.mock("./data-plane.js", () => ({ approvedRunIn: async () => "approved-1" }));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({ "x-service-assertion": "a" }) }));

vi.mock("./safe-fetch.js", () => ({
  internalFetch: async (url: string, init: { body: string }) => {
    ended.push({ url, ...(JSON.parse(init.body) as Record<string, unknown>) });
    return new Response(JSON.stringify({ success: true, ...spaces.answer }), { status: spaces.status });
  },
}));

vi.mock("./spaces-request-auth.js", () => ({
  runClawUserToken: async (runId: string) => tokens.get(runId),
  rememberRunClawUserToken: async (runId: string, token: string) => {
    tokens.set(runId, token);
  },
}));

vi.mock("./run-control.js", () => ({
  runFor: async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    runs.push({ body, who });
    await hooks.duringStart?.();
    if (hooks.startError) return { ok: false, error: hooks.startError, sessionId: body["sessionId"] };
    return { ok: true, sessionId: body["sessionId"] };
  },
}));

vi.mock("../routes/webhook.js", () => ({
  // As session-context.ts setSession: a text needs its run's marker, which exists once the run started.
  setSession: async (sessionId: string, ctx: { task?: string }) => {
    const started = runs.some((r) => r.body["sessionId"] === sessionId);
    if (ctx.task && !started) throw new Error("plain text and no stored run");
    if (started && hooks.sessionError) throw new Error("redis down");
    sessions.push({ id: sessionId, task: ctx.task, started });
  },
  reconcileStoppedRuns: async () => {
    reconcile.calls++;
    return reconcile.answer;
  },
}));

vi.mock("../queue/run-recovery-worker.js", () => ({
  registerRunRecovery: async (params: Record<string, unknown>) => {
    watchdogs.push(params);
  },
}));

import {
  brainBuildRunEnded,
  brainBuildStarted,
  clearBrainStopRequest,
  endDeadBrainBuild,
  forgetUnstartedBrainBuild,
  keepBrainBuildApproval,
  markBrainBuildStarting,
  MAX_BUILD_BATCHES,
  redrawBrainCard,
  rememberBrainBuildRun,
  requestBrainStop,
  type CurrentBuildRun,
} from "./brain-card.js";

import { readNote, signNote } from "./session-note.js";

const conv = "conv-1";
const buildKey = `sealed:brain-build-run:${conv}`;
const first: CurrentBuildRun = {
  sessionId: "run-1",
  spacesUserId: "su-1",
  workspaceId: "ws-1",
  clawUserId: "cu-1",
  batch: 1,
  startedAt: 1_700_000_000_000,
  dispatchPayload: { sessionId: "run-1", conversationId: conv, agentSlug: "brain-builder", task: "Build my brain (Build all)" },
  sessionContext: { conversationId: conv, agentSlug: "brain-builder", traceId: "brain-build_run-1" },
};
const current = (): CurrentBuildRun | null => readNote<CurrentBuildRun>(buildKey, store.get(buildKey));

describe("brainBuildRunEnded", () => {
  beforeEach(async () => {
    store.clear();
    tokens.clear();
    ended.length = 0;
    runs.length = 0;
    sessions.length = 0;
    watchdogs.length = 0;
    drawn.length = 0;
    hooks.duringStart = undefined;
    hooks.startError = undefined;
    hooks.sessionError = false;
    hooks.beforeDraw = undefined;
    reconcile.calls = 0;
    spaces.answer = { stopped: false, waiting: 5, lastBatchFailed: false };
    spaces.status = 200;
    tokens.set("run-1", "claw-user-token");
    await rememberBrainBuildRun(conv, first);
  });

  it("acts on its own record only: a plain one, or another conversation's, is no build", async () => {
    for (const raw of [JSON.stringify(first), signNote("sealed:brain-build-run:conv-2", first)]) {
      store.set(buildKey, raw);
      expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
      expect(store.get(buildKey)).toBe(raw);
    }
    expect(ended).toEqual([]);
    expect(runs).toEqual([]);
  });

  it("one caller takes the record, also when its approved run is added between the read and the take", async () => {
    await rememberBrainBuildRun(conv, first);
    hooks.beforeTake = () => {
      hooks.beforeTake = undefined;
      store.set(buildKey, signNote(buildKey, { ...first, approvedRun: "approved-1" }));
    };
    spaces.answer = { stopped: false, waiting: 0, lastBatchFailed: false };
    await Promise.all([brainBuildRunEnded(conv, ["run-1"], { completed: true }), brainBuildRunEnded(conv, ["run-1"], { completed: true })]);
    expect(ended).toHaveLength(1);
    expect(current()).toBeNull();
  });

  it("starts the next batch in a session of its own, as the data plane's brain-next-batch turn", async () => {
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(true);

    // Spaces was told whose build ended.
    expect(ended).toEqual([{ url: "http://spaces.local/api/internal/claw/brain-build-ended", userId: "su-1", workspaceId: "ws-1", runStartedAt: 1_700_000_000_000 }]);

    // One continuation run, for the same person, with no task of claw-auth's beyond its label.
    expect(runs).toHaveLength(1);
    const { body, who } = runs[0]!;
    const next = String(body["sessionId"]);
    expect(next).not.toBe("run-1");
    expect(who).toEqual({ userId: "cu-1", goalTurn: { turn: "brain-next-batch", maxTurns: MAX_BUILD_BATCHES } });
    expect(body["piSessionConversationId"]).toBe(`${conv}__build__${next}`);
    expect(body["conversationId"]).toBe(conv);
    expect(body["idempotencyKey"]).toBe(`brain-build_${next}`);

    // It acts with the click's token, is the conversation's build run now, and has a watchdog without retries.
    expect(tokens.get(next)).toBe("claw-user-token");
    expect(current()).toMatchObject({ sessionId: next, batch: 2 });
    expect(sessions).toEqual([
      { id: next, task: "", started: false },
      { id: next, task: "Build my brain (batch 2)", started: true },
    ]);
    expect(watchdogs).toHaveLength(1);
    expect(watchdogs[0]).toMatchObject({ rootSessionId: next, maxRetries: 0 });
  });

  it("does nothing for a run that is not the conversation's current build run", async () => {
    expect(await brainBuildRunEnded(conv, ["an-older-run"], { completed: true })).toBe(false);
    expect(ended).toHaveLength(0);
    expect(runs).toHaveLength(0);
    expect(current()).toMatchObject({ sessionId: "run-1" });
  });

  it("stops the chain after a run that did not complete (stopped, failed, or gone silent)", async () => {
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: false })).toBe(false);
    expect(ended).toHaveLength(1);
    expect(runs).toHaveLength(0);
    expect(current()).toBeNull();
  });

  it.each([
    ["the batch left items unfinished", { stopped: true, waiting: 5, lastBatchFailed: false }],
    ["an item of the batch failed", { stopped: false, waiting: 5, lastBatchFailed: true }],
    ["nothing is waiting", { stopped: false, waiting: 0, lastBatchFailed: false }],
  ])("starts no next batch when %s", async (_why, answer) => {
    spaces.answer = answer;
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
    expect(runs).toHaveLength(0);
  });

  it("starts no next batch when Spaces refuses, past the click's batch limit, or when the click's token expired", async () => {
    spaces.status = 403;
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);

    await rememberBrainBuildRun(conv, { ...first, batch: MAX_BUILD_BATCHES });
    spaces.status = 200;
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);

    await rememberBrainBuildRun(conv, first);
    tokens.clear();
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
    expect(runs).toHaveLength(0);
  });

  it("starts no next batch after a run someone stopped, even when it reports completed", async () => {
    const { noteRunStopped } = await import("./brain-run-stops.js");
    await noteRunStopped("run-1");
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
    expect(ended).toHaveLength(1);
    // Spaces is told, so the unfinished items don't lose a try.
    expect(ended[0]).toMatchObject({ stoppedByPerson: true });
    expect(runs).toHaveLength(0);
  });

  it("a click whose run did not start leaves no record, and nothing is reported as ended", async () => {
    await forgetUnstartedBrainBuild(conv, "another-run");
    expect(current()).not.toBeNull();
    await forgetUnstartedBrainBuild(conv, "run-1");
    expect(current()).toBeNull();
    expect(ended).toHaveLength(0);
  });

  it("continues the Build all click's approved run when it was kept, not the DM's latest", async () => {
    await rememberBrainBuildRun(conv, { ...first, approvedRun: { runId: "run_click" } });
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(true);
    expect(runs[0]!.who).toMatchObject({ continuesRun: { runId: "run_click" } });
    expect(current()).toMatchObject({ approvedRun: { runId: "run_click" } });
  });

  it("acts once when a result and run recovery report the same end", async () => {
    const [a, b] = await Promise.all([
      brainBuildRunEnded(conv, ["run-1"], { completed: true }),
      brainBuildRunEnded(conv, ["run-1"], { completed: false }),
    ]);
    expect([a, b].filter(Boolean).length).toBeLessThanOrEqual(1);
    expect(ended).toHaveLength(1);
  });

  it("ends a build whose run died, when Stop finds no live run: its record goes and no batch follows", async () => {
    await endDeadBrainBuild(conv);
    expect(ended).toHaveLength(1);
    expect(current()).toBeNull();
    expect(runs).toHaveLength(0);
    // Nothing on record: nothing to end.
    await endDeadBrainBuild(conv);
    expect(ended).toHaveLength(1);
  });

  const cardKey = "sealed:brain-card:ws-1:su-1";
  const saveCard = (lastState: Record<string, unknown>) => {
    store.set(cardKey, signNote(cardKey, { messageId: "m-1", channelId: "dm-1", conversationId: conv }));
    store.set("sealed:brain-card-state:ws-1:su-1", signNote("sealed:brain-card-state:ws-1:su-1", lastState));
  };

  it("tells Spaces again while it is unreachable, and redraws the card even when it never answers", async () => {
    vi.useFakeTimers();
    try {
      saveCard({ calls: 0, files: 2 });
      spaces.status = 503;
      const result = brainBuildRunEnded(conv, ["run-1"], { completed: true });
      await vi.runAllTimersAsync();
      expect(await result).toBe(false);
      expect(ended).toHaveLength(3);
      // Not left on "Building…": its Stop would find nothing to end.
      expect(drawn.at(-1)).toContain("Build all");
      expect(drawn.at(-1)).not.toContain("Building your brain");
    } finally {
      vi.useRealTimers();
    }
  });

  it("redraws from the state saved when its turn comes, not from one read before", async () => {
    store.delete(buildKey);
    saveCard({ calls: 0, files: 0, building: [{ name: "old.md", state: "building" }] });
    // Spaces' "done" card lands while the redraw is still looking up the bot.
    hooks.beforeDraw = () => saveCard({ calls: 0, files: 0, lastRun: { built: 1, failed: [], stopped: false, pagesCreated: 1, pagesUpdated: 0 } });
    await redrawBrainCard("ws-1", "su-1");
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toContain("Brain updated");
    expect(drawn[0]).not.toContain("old.md");
  });

  it("Stop between two batches: no next one starts", async () => {
    await requestBrainStop(conv);
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
    expect(runs).toHaveLength(0);
    // A new Build all is not about that Stop.
    await clearBrainStopRequest(conv);
    await rememberBrainBuildRun(conv, first);
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(true);
  });

  it("Stop while the next batch is starting: its record stays, and the run is cancelled once it exists", async () => {
    hooks.duringStart = async () => {
      await requestBrainStop(conv);
      expect(await endDeadBrainBuild(conv, { spacesUserId: "su-1", workspaceId: "ws-1" })).toBe("starting");
    };
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(true);
    expect(reconcile.calls).toBe(1);
    // Its end is reported when the cancelled run comes back: the record is still there for it.
    const next = String(runs[0]!.body["sessionId"]);
    expect(current()).toMatchObject({ sessionId: next });
    expect(ended).toHaveLength(1);
    await brainBuildRunEnded(conv, [next], { completed: false });
    expect(ended[1]).toMatchObject({ stoppedByPerson: true });
    expect(current()).toBeNull();
  });

  it("Stop while the click's own run is starting is seen once it started", async () => {
    await markBrainBuildStarting("run-1");
    await requestBrainStop(conv);
    expect(await endDeadBrainBuild(conv)).toBe("starting");
    expect(await brainBuildStarted(conv, "run-1")).toBe(true);
    expect(reconcile.calls).toBe(1);
    expect(current()).toMatchObject({ sessionId: "run-1" });
  });

  it("Stop with no build on record: Spaces is told, so the card gets its real state", async () => {
    store.delete(buildKey);
    expect(await endDeadBrainBuild(conv, { spacesUserId: "su-1", workspaceId: "ws-1" })).toBe("none");
    expect(ended).toEqual([expect.objectContaining({ userId: "su-1", workspaceId: "ws-1", stoppedByPerson: true })]);
  });

  it("a batch that started goes on when its session could not be stored again", async () => {
    hooks.sessionError = true;
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(true);
    expect(current()).toMatchObject({ batch: 2 });
    expect(watchdogs).toHaveLength(1);
  });

  it("the approved run is kept on the record, unless the run ended meanwhile", async () => {
    await keepBrainBuildApproval(conv, "run-1", "cu-1");
    expect(current()).toMatchObject({ sessionId: "run-1", approvedRun: "approved-1" });
    await rememberBrainBuildRun(conv, first);
    hooks.beforeTake = () => {
      hooks.beforeTake = undefined;
      store.delete(buildKey);
    };
    await keepBrainBuildApproval(conv, "run-1", "cu-1");
    expect(current()).toBeNull();
  });

  it("a build record that doesn't open is not shown as a build", async () => {
    store.set(buildKey, JSON.stringify(first));
    saveCard({ calls: 1, files: 0, continuing: true });
    await redrawBrainCard("ws-1", "su-1");
    expect(drawn[0]).toContain("Build all");
  });

  it("a next batch that does not start leaves no record", async () => {
    hooks.startError = "approval-required";
    expect(await brainBuildRunEnded(conv, ["run-1"], { completed: true })).toBe(false);
    expect(current()).toBeNull();
  });

  it("matches a retried run by its recovery root", async () => {
    expect(await brainBuildRunEnded(conv, ["retry-7", "run-1"], { completed: true })).toBe(true);
  });
});
