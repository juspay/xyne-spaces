import { createServer, type Server } from 'http';
import { config } from '@/config/env';
import { createApp } from '@/framework/createApp';
import { mountRoute } from '@/framework/api';
import { checkNoExpressRoutes } from '@/framework/legacyRoutes';
import { errorHandler, notFoundHandler } from '@/middleware/errorHandler';
import { initializeOpenTelemetry, shutdownOpenTelemetry } from '@/services/otel';
import { internalContentComposeBatch, internalContentExtractBatch } from '@/api/internal/content.controller';
import { health, liveness, readiness } from '@/api/health/health.controller';
import { logger } from '@/utils/logger';

/**
 * The backend started with TRANSFORMER_ONLY=true: the transformer the encryption service calls
 * (EXTRACTOR_URL, `/api/internal/content/{extract-batch,compose-batch}`) and the health probes,
 * nothing else. No database, Redis, queues or websockets; it loads only what these routes need,
 * never the routes file. The API backend (app.ts) serves everything but these routes.
 */
export class Transformer {
  private server: Server | undefined;

  public async listen(): Promise<void> {
    initializeOpenTelemetry();
    const app = createApp();
    mountRoute(internalContentExtractBatch, 'public');
    mountRoute(internalContentComposeBatch, 'public');
    mountRoute(health, 'public');
    mountRoute(readiness, 'public');
    mountRoute(liveness, 'public');
    checkNoExpressRoutes(app);
    app.use(notFoundHandler);
    app.use(errorHandler);
    const server = createServer(app);
    this.server = server;
    await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
    logger.info(`Transformer is running on ${config.host}:${config.port} in ${config.env} mode`);
  }

  public async shutdown(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    await shutdownOpenTelemetry();
  }
}
