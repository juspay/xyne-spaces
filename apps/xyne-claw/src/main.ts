import { trackHttpHandler, drainHttpHandlers } from './http-work.js';
import { beginToolDrain, closeToolResources } from "xyne-claw-shared/shutdown";
// Identify this process in structured logs (overridden by deployment env).
process.env.SERVICE_NAME ||= "xyne-claw";

import express from "express";
import { DATA_DIR_IS_EXPLICIT, PATHS, SERVER } from "./config.js";
import { initStore } from "./store.js";
import { runRouter, getActiveRunCount, getActiveSessionIds, cancelActiveRunsForDrain, describeActiveRuns, requestActiveRunHandoffs } from "./routes/run.js";
import { curatorRouter } from "./routes/curator.js";
import { userMemoryRouter } from "./routes/user-memory.js";
import { failureCuratorRouter } from "./routes/failure-curator.js";
import { usagePatternCuratorRouter } from "./routes/usage-pattern-curator.js";
import { goalJudgeRouter } from "./routes/goal-judge.js";
import { inboxRouter } from "./routes/inbox.js";
import { debugRouter } from "./routes/debug.js";
import { taskCommandsInternalRouter } from "./routes/task-commands-internal.js";
import { evalJudgeRouter } from "./routes/eval-judge.js";
import { evalExtractRouter } from "./routes/eval-extract.js";
import { entityLlmRouter } from "./routes/entity-llm.js";
import { chatTitleRouter } from "./routes/chat-title.js";
import { attachmentsRouter } from "./routes/attachments.js";
import { xorDecideTryRouter } from "./routes/xor-decide-try.js";
import { litellmModelsRouter } from "./routes/litellm-models.js";
import { workflowSandboxRouter } from "./routes/workflow-sandbox.js";
import { startSessionCleanup, flushAllActiveSessions } from "./session-store.js";
import { beginDraining, isDraining } from "./drain.js";
import { RUN_EXECUTION_QUEUE_NAME, markRunQueueDrainPaused, runQueueConcurrency, runQueueConnectionOptions, startRunQueueWorker } from "./run-queue-worker.js";
import { startLoopWatchdog, stopLoopWatchdog } from "./loop-watchdog.js";
import { startPressureMetrics } from "./pressure.js";
import { startTelemetry, stopTelemetry } from "./telemetry.js";
import { stopRunControlSubscriber } from "./run-control.js";
import { createLogger } from "./logger.js";
import { installSandboxRepoConfigLoader } from "./sandbox-repo-configs.js";
import { startPodAddressPublisher } from "./run-ownership.js";
import { installGlobalHttpDispatcher } from "./http-dispatcher.js";
import { flushLlmUsage, usageScopeMiddleware } from "./llm-usage.js";
const log = createLogger("main");

log.info(`[startup] global HTTP dispatcher capped at ${installGlobalHttpDispatcher()} connections per origin`);

const DRAIN_TIMEOUT_MS = Number(process.env["DRAIN_TIMEOUT"] ?? 900) * 1_000;
const FATAL_FLUSH_TIMEOUT_MS = Number(process.env["FATAL_FLUSH_TIMEOUT_MS"] ?? 30_000);
const HANDOFF_TURN_CAP_MS = Number(process.env["XYNE_HANDOFF_TURN_CAP_MS"] ?? 120_000);

// Fail closed at boot. Every route is gated by the S2S key; serving without it
// would leave the whole API unauthenticated. Refuse to start unless the key is
// configured — there is no insecure escape hatch.
if (!SERVER.s2sKey) {
  log.error("[startup] FATAL: XYNE_CLAW_S2S_KEY is not set. Refusing to boot an unauthenticated service. Set the key.");
  process.exit(1);
}

// Sessions are the pod's heaviest writer. Defaulting the location means they
// land wherever cwd happens to be, which is the container's own writable layer
// unless a volume is mounted there — that filled the node's disk in prod
// (ENOSPC, 2026-09). Say so at boot rather than discovering it from a full disk.
if (!DATA_DIR_IS_EXPLICIT && process.env["NODE_ENV"] === "production") {
  log.warn(
    `[startup] XYNE_CLAW_DATA_DIR is not set — session data will be written to ${PATHS.dataDir}. ` +
    "If no volume is mounted there, sessions consume the node's ephemeral storage. " +
    "Point XYNE_CLAW_DATA_DIR at the mounted sessions volume.",
  );
}


startLoopWatchdog();
startPressureMetrics(getActiveRunCount);
const runQueueConnection = runQueueConnectionOptions();
startTelemetry({
  activeRuns: getActiveRunCount,
  runCapacity: runQueueConcurrency(),
  runQueue: runQueueConnection ? { name: RUN_EXECUTION_QUEUE_NAME, connection: runQueueConnection } : null,
});
initStore();
installSandboxRepoConfigLoader();
startSessionCleanup();
const runQueueWorker = startRunQueueWorker();

const app = express();
app.use(express.json({ limit: "50mb" }));
app.use(trackHttpHandler(usageScopeMiddleware));

app.get("/health", trackHttpHandler((_req, res) => {
  res.json({ status: "ok", service: "xyne-claw", uptime: process.uptime() });
}));

app.get("/healthz/ready", trackHttpHandler((_req, res) => {
  if (isDraining()) {
    res.status(503).json({ status: "draining", service: "xyne-claw", activeRuns: getActiveRunCount(), activeSessionIds: getActiveSessionIds() });
    return;
  }
  res.json({ status: "ready", service: "xyne-claw", activeRuns: getActiveRunCount(), activeSessionIds: getActiveSessionIds() });
}));

app.use(trackHttpHandler((req, res, next) => {
  if (isDraining() && !/^\/run\/[^/]+\/(cancel|interrupt-with-reply)$/.test(req.path)) {
    res.status(503).set('Connection', 'close').json({ error: 'Service draining' });
    return;
  }
  next();
}));
app.use(trackHttpHandler(runRouter));
app.use(trackHttpHandler(curatorRouter));
app.use(trackHttpHandler(userMemoryRouter));
app.use(trackHttpHandler(failureCuratorRouter));
app.use(trackHttpHandler(usagePatternCuratorRouter));
app.use(trackHttpHandler(goalJudgeRouter));
app.use(trackHttpHandler(inboxRouter));
app.use(trackHttpHandler(debugRouter));
app.use(trackHttpHandler(taskCommandsInternalRouter));
app.use(trackHttpHandler(evalJudgeRouter));
app.use(trackHttpHandler(evalExtractRouter));
app.use(trackHttpHandler(entityLlmRouter));
app.use(trackHttpHandler(xorDecideTryRouter));
app.use(trackHttpHandler(chatTitleRouter));
app.use(trackHttpHandler(attachmentsRouter));
app.use(trackHttpHandler(litellmModelsRouter));
app.use(trackHttpHandler(workflowSandboxRouter));

const server = app.listen(SERVER.port, () => {
  log.info(`[xyne-claw] Server listening on port ${SERVER.port}`);
  startPodAddressPublisher(SERVER.port);
});

let shuttingDown = false;
async function waitForActiveRuns(maxMs: number): Promise<"idle" | "timeout"> {
  const deadline = Date.now() + maxMs;
  while (getActiveRunCount() > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return getActiveRunCount() === 0 ? "idle" : "timeout";
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  beginDraining();
  beginToolDrain();
  // Start the absolute deadline BEFORE pausing a queue or awaiting any close.
  const hardExitMs = DRAIN_TIMEOUT_MS + FATAL_FLUSH_TIMEOUT_MS + 60_000;
  const deadline = setTimeout(() => {
    log.error('[drain] absolute shutdown deadline exceeded');
    process.exit(1);
  }, hardExitMs);
  log.info(`[xyne-claw] ${signal}. Draining active runs (timeoutMs=${DRAIN_TIMEOUT_MS}).`);
  // Black-box recorder: enumerate every in-flight run NOW, at drain start. If
  // an external kill (node scale-down, force delete, kata teardown) bypasses
  // the drain, this is the only surviving record of exactly which runs died.
  for (const r of describeActiveRuns()) {
    log.warn(`[drain] inflight at ${signal}: session=${r.sessionId} agent=${r.agentSlug} user=${r.userId} ageS=${r.ageS}`);
  }
  if (runQueueWorker) {
    markRunQueueDrainPaused();
    await runQueueWorker.pause(true);
    log.info("[xyne-claw] run queue worker paused; no longer claiming queued runs.");
  }
  const requested = requestActiveRunHandoffs(HANDOFF_TURN_CAP_MS);
  log.warn(`[xyne-claw] requested drain checkpoint for ${requested} active run(s) (turnCapMs=${HANDOFF_TURN_CAP_MS}).`);


  const result = await waitForActiveRuns(DRAIN_TIMEOUT_MS);
  if (result === "timeout" && getActiveRunCount() > 0) {
    const cancelled = cancelActiveRunsForDrain("DRAIN_TIMEOUT");
    log.warn(`[xyne-claw] Drain deadline reached; cancelled ${cancelled} active run(s).`);
    await waitForActiveRuns(Math.min(30_000, FATAL_FLUSH_TIMEOUT_MS)).catch(() => "timeout");
  }

  // Non-run routes (curators/judges/etc.) may still be doing LLM work. Join
  // HTTP before flushing telemetry, usage or destroying sandbox/tool resources.
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeIdleConnections();
  });
  if (getActiveRunCount() > 0) throw new Error('Active runs remain after cancellation');
  if (runQueueWorker) await runQueueWorker.close();
  await drainHttpHandlers();
  await closeToolResources();
  await flushAllActiveSessions(FATAL_FLUSH_TIMEOUT_MS);
  await stopRunControlSubscriber();
  await flushLlmUsage(FATAL_FLUSH_TIMEOUT_MS);
  await stopTelemetry();
  stopLoopWatchdog();
  clearTimeout(deadline);
  process.exit(result === "idle" ? 0 : 1);
}

process.on("SIGINT", () => { void shutdown("SIGINT").catch(error => { log.error("[shutdown] failed", error); process.exit(1); }); });
process.on("SIGTERM", () => { void shutdown("SIGTERM").catch(error => { log.error("[shutdown] failed", error); process.exit(1); }); });

async function fatalFlushAndExit(kind: string, reason: unknown): Promise<void> {
  log.error(`[xyne-claw] ${kind} — flushing active sessions before exit:`, reason);
  beginDraining();
  setTimeout(() => process.exit(1), FATAL_FLUSH_TIMEOUT_MS + 5_000).unref();
  await Promise.all([
    flushAllActiveSessions(FATAL_FLUSH_TIMEOUT_MS).catch((err) => {
      log.error(`[xyne-claw] fatal flush failed after ${kind}:`, err);
    }),
    flushLlmUsage(),
  ]);
  server.close(() => process.exit(1));
}

process.on("uncaughtException", (err: Error) => {
  void fatalFlushAndExit("uncaughtException", err);
});

// Unhandled rejections must NOT kill the pod. A stray promise in SDK code
// (e.g. kata-sdk's sandboxclaim DELETE racing a claim that's already gone →
// 404 HttpError) says nothing about process health — exiting here turned a
// harmless cleanup race into a full pod crash that killed every in-flight
// run (prod, 2026-07-06, ~30-min crash loop). Registering this handler also
// suppresses Node's default crash-on-unhandled-rejection. Log loudly so the
// offending call site gets a .catch added; only uncaughtException (truly
// corrupted state) flushes and exits.
process.on("unhandledRejection", (reason: unknown) => {
  log.error("[xyne-claw] unhandledRejection (non-fatal — add a .catch at the call site):", reason);
});

export { app };
