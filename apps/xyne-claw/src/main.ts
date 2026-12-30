// Identify this process in structured logs (overridden by deployment env).
process.env.SERVICE_NAME ||= "xyne-claw";

import express from "express";
import { DATA_DIR_IS_EXPLICIT, PATHS, SERVER } from "./config.js";
import { initStore } from "./store.js";
import { runRouter, getActiveRunCount, cancelActiveRunsForDrain, describeActiveRuns, requestActiveRunHandoffs } from "./routes/run.js";
import { curatorRouter } from "./routes/curator.js";
import { userMemoryRouter } from "./routes/user-memory.js";
import { usagePatternCuratorRouter } from "./routes/usage-pattern-curator.js";
import { goalJudgeRouter } from "./routes/goal-judge.js";
import { inboxRouter } from "./routes/inbox.js";
import { debugRouter } from "./routes/debug.js";
import { taskCommandsInternalRouter } from "./routes/task-commands-internal.js";
// import { entityLlmRouter } from "./routes/entity-llm.js"; // disabled below: no caller
import { attachmentsRouter } from "./routes/attachments.js";
import { xorDecideTryRouter } from "./routes/xor-decide-try.js";
import { litellmModelsRouter } from "./routes/litellm-models.js";
// import { workflowSandboxRouter } from "./routes/workflow-sandbox.js"; // disabled below: no caller
import { startSessionCleanup, flushAllActiveSessions } from "./session-store.js";
import { beginDraining, isDraining } from "./drain.js";
import { readinessReply } from "./readiness.js";
import { runQueueConcurrency } from "./automation-cap.js";
import { RUN_EXECUTION_QUEUE_NAME, markRunQueueDrainPaused, runQueueConnectionOptions, startRunQueueWorker } from "./run-queue-worker.js";
import { startLoopWatchdog, stopLoopWatchdog } from "./loop-watchdog.js";
import { startPressureMetrics } from "./pressure.js";
import { startTelemetry, stopTelemetry } from "./telemetry.js";
import { stopRunControlSubscriber } from "./run-control.js";
import { createLogger } from "./logger.js";
import { installSandboxRepoConfigLoader } from "./sandbox-repo-configs.js";
import { startIdleSandboxSweep } from "xyne-claw-shared";
import { signSandboxCall } from "./service-assertion.js";
import { startPodAddressPublisher } from "./run-ownership.js";
import { installGlobalHttpDispatcher } from "./http-dispatcher.js";
import { flushLlmUsage, usageScopeMiddleware } from "./llm-usage.js";
import { serviceSigningConfigured } from "./service-assertion.js";
import { gatewayUrlProblem } from "./gateway-llm.js";
const log = createLogger("main");

log.info(`[startup] global HTTP dispatcher capped at ${installGlobalHttpDispatcher()} connections per origin`);

// The pod has 300 s from SIGTERM: this, then up to 30 s each for cancelled runs to stop, sessions to be saved and usage to be sent.
const DRAIN_TIMEOUT_MS = Number(process.env["DRAIN_TIMEOUT"] ?? 180) * 1_000;
const FATAL_FLUSH_TIMEOUT_MS = Number(process.env["FATAL_FLUSH_TIMEOUT_MS"] ?? 30_000);
const HANDOFF_TURN_CAP_MS = Number(process.env["XYNE_HANDOFF_TURN_CAP_MS"] ?? 120_000);

// Fail closed at boot. Calls to claw-auth are signed with the runtime's own key,
// and every inbound route accepts only claw-auth's signed assertions. Without
// either the runtime can't work, so refuse to start — no insecure escape hatch.
if (!serviceSigningConfigured()) {
  log.error("[startup] FATAL: CLAW_RUNTIME_PRIVATE_KEY is missing or not an EC P-256 key. Refusing to boot. Set the key.");
  process.exit(1);
}
// Conversation content is only ever sealed (the vault) or behind references (the data
// plane); there is no plaintext mode.
if (!SERVER.encryptionUrl || !SERVER.dataPlaneUrl) {
  log.error("[startup] FATAL: CLAW_ENCRYPTION_URL and CLAW_DATA_PLANE_URL are required. Refusing to boot.");
  process.exit(1);
}
if (!(process.env["CLAW_SERVICE_PUBLIC_KEYS"] ?? "").trim()) {
  log.error("[startup] FATAL: CLAW_SERVICE_PUBLIC_KEYS is not set, so no inbound call from claw-auth can be verified. Refusing to boot.");
  process.exit(1);
}
// Every model call would throw on this URL; say so once, here.
const litellmUrlProblem = gatewayUrlProblem();
if (litellmUrlProblem) {
  log.error(`[startup] FATAL: LITELLM_URL: ${litellmUrlProblem}. Refusing to boot.`);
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
startIdleSandboxSweep(signSandboxCall);
startSessionCleanup();
const runQueueWorker = startRunQueueWorker();

const app = express();
app.use(express.json({ limit: "50mb" }));
app.use(usageScopeMiddleware);

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "xyne-claw", uptime: process.uptime() });
});

app.get("/healthz/ready", (_req, res) => {
  const { status, body } = readinessReply(isDraining(), getActiveRunCount());
  res.status(status).json(body);
});

app.use(runRouter);
app.use(curatorRouter);
app.use(userMemoryRouter);
app.use(usagePatternCuratorRouter);
app.use(goalJudgeRouter);
app.use(inboxRouter);
app.use(debugRouter);
app.use(taskCommandsInternalRouter);
// Disabled: claw-auth's entity extraction is off (its http/routes.ts).
// app.use(entityLlmRouter);
app.use(xorDecideTryRouter);
app.use(attachmentsRouter);
app.use(litellmModelsRouter);
// Disabled: claw-auth's workflow sandbox route is off (its http/routes.ts).
// app.use(workflowSandboxRouter);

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
  log.info(`[xyne-claw] ${signal}. Draining active runs (timeoutMs=${DRAIN_TIMEOUT_MS}).`);
  // Black-box recorder: enumerate every in-flight run NOW, at drain start. If
  // an external kill (node scale-down, force delete, kata teardown) bypasses
  // the drain, this is the only surviving record of exactly which runs died.
  for (const r of describeActiveRuns()) {
    log.warn(`[drain] inflight at ${signal}: session=${r.sessionId} agent=${r.agentSlug} user=${r.userId} ageS=${r.ageS}`);
  }
  if (runQueueWorker) {
    markRunQueueDrainPaused();
    await runQueueWorker.pause(true).catch((err) => {
      log.error("[xyne-claw] run queue worker pause failed:", err);
    });
    log.info("[xyne-claw] run queue worker paused; no longer claiming queued runs.");
  }
  const requested = requestActiveRunHandoffs(HANDOFF_TURN_CAP_MS);
  log.warn(`[xyne-claw] requested drain checkpoint for ${requested} active run(s) (turnCapMs=${HANDOFF_TURN_CAP_MS}).`);

  const hardExitMs = DRAIN_TIMEOUT_MS + FATAL_FLUSH_TIMEOUT_MS + 60_000;
  setTimeout(() => process.exit(1), hardExitMs).unref();

  const result = await waitForActiveRuns(DRAIN_TIMEOUT_MS);
  if (result === "timeout" && getActiveRunCount() > 0) {
    const cancelled = cancelActiveRunsForDrain("DRAIN_TIMEOUT");
    log.warn(`[xyne-claw] Drain deadline reached; cancelled ${cancelled} active run(s).`);
    await waitForActiveRuns(Math.min(30_000, FATAL_FLUSH_TIMEOUT_MS)).catch(() => "timeout");
  }

  await flushAllActiveSessions(FATAL_FLUSH_TIMEOUT_MS).catch((err) => {
    log.error("[xyne-claw] flushAllActiveSessions during drain failed:", err);
  });
  if (runQueueWorker) {
    await runQueueWorker.close().catch((err) => {
      log.error("[xyne-claw] run queue worker close failed:", err);
    });
  }
  await stopRunControlSubscriber().catch((err) => {
    log.error("[xyne-claw] run control subscriber close failed:", err);
  });
  await flushLlmUsage(FATAL_FLUSH_TIMEOUT_MS);
  await stopTelemetry();
  stopLoopWatchdog();
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => { void shutdown("SIGINT"); });
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });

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
