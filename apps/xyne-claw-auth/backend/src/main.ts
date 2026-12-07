// First, so every outbound fetch goes through the egress proxy where one is set.
import "./boot/egress-proxy.js";
import { prisma } from './db.js';
import { trackHttpHandler, drainHttpHandlers } from './http-work.js';

import { beginToolDrain, closeToolResources } from "xyne-claw-shared/shutdown";
import { beginMcpDrain, closeMcpResources } from "./mcp/runner.js";
import { createLogger } from "./logger.js";
const log = createLogger("main");

// Identify this process in structured logs (overridden by deployment env).
process.env.SERVICE_NAME ||= "xyne-claw-auth";

import express from "express";
import { CONFIG, encryptionKeys } from "./config.js";
import { installParsers } from "./http/parsers.js";
import { mountRoutes } from "./http/routes.js";
import { bootWorkers, drainWorkers, shutdownWorkers } from "./boot/workers.js";
import { initializeOpenTelemetry, shutdownOpenTelemetry } from "./otel/telemetry.js";
import { registerDailyBriefGauges } from "./otel/daily-brief-metrics.js";
import { redisService } from "./redis.js";
import { agentRunRepository, settleRunStatsWrites } from "./repositories/agentRunRepository.js";
import { startEventLoopMonitor } from "./lib/event-loop-monitor.js";

// Fail at boot, not on the first request, when ENCRYPTION_KEY is missing or malformed.
encryptionKeys();

const app = express();
// How many reverse proxies sit in front of this process. Without it Express
// reads `req.ip` from the socket, which behind a load balancer is the balancer
// for every request, so every IP-keyed limiter (sign-in especially) becomes one
// bucket shared by the whole company. A count rather than `true`: trusting the
// whole chain lets a client forge X-Forwarded-For and pick its own bucket.
app.set("trust proxy", CONFIG.trustedProxyHops);
installParsers(app);
let shuttingDown = false;
app.use(trackHttpHandler((req, res, next) => {
  // These routes retain their existing auth middleware. Drain is not an auth bypass.
  const dependencyRequest = req.path.startsWith('/claw/api/v1/tools/') ||
    req.path.startsWith('/claw/api/v1/internal/') ||
    ['/claw/api/v1/webhook/result', '/claw/api/v1/webhook/progress'].includes(req.path);
  if (shuttingDown && !dependencyRequest) {
    res.status(503).set('Connection', 'close').json({ error: 'Service draining' });
    return;
  }
  next();
}));
mountRoutes(app);

initializeOpenTelemetry();
registerDailyBriefGauges();

startEventLoopMonitor();

/** Bounded wait on the tool-invocation flush and post-commit metrics writes; they can outlast the pod's grace period. */
const SHUTDOWN_FLUSH_MS = 5_000;

const server = app.listen(CONFIG.port, () => {
  log.info(`[xyne-claw-auth] Server listening on port ${CONFIG.port}`);

  bootWorkers();
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  beginToolDrain();
  beginMcpDrain();
  const deadline = setTimeout(() => {
    log.error('[shutdown] deadline exceeded; drain incomplete');
    process.exit(1);
  }, 55_000);
  log.info(`[xyne-claw-auth] ${signal}. Shutting down.`);
  try {
    await drainWorkers();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeIdleConnections();
    });
    await drainHttpHandlers();
    await closeToolResources();
    await closeMcpResources();
    await shutdownWorkers();
    const flushed = await Promise.race([
      Promise.all([agentRunRepository.flushAllToolInvocations(), settleRunStatsWrites()]).then(() => true),
      new Promise<false>(resolve => setTimeout(() => resolve(false), SHUTDOWN_FLUSH_MS).unref()),
    ]);
    if (!flushed) throw new Error('Tool invocation/stat writes did not finish');
    await redisService.disconnect();
    await prisma.$disconnect();
    await shutdownOpenTelemetry();
    clearTimeout(deadline);
    process.exit(0);
  } catch (error) {
    log.error('[shutdown] failed', error);
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

process.on("uncaughtException", (err: Error) => {
  log.error("[xyne-claw-auth] Uncaught exception — draining connections:", err);
  server.close(() => process.exit(1));
  setTimeout(() => process.exit(1), 10_000).unref();
});

process.on("unhandledRejection", (reason: unknown) => {
  log.error("[xyne-claw-auth] Unhandled rejection:", reason);
});

export { app };
