import './profiling.js';
import { config } from '@/config/env';
import { describeRejection, logger } from '@/utils/logger';
import { assertJwtSecretConfigured } from '@/services/jwtService';
import { initTextHashKey } from '@/utils/formEntityValueHash';


process.on('unhandledRejection', (reason: unknown, _promise: Promise<unknown>) => {
  logger.error('UNHANDLED REJECTION', {
    error: describeRejection(reason),
  });
});

process.on('uncaughtException', (error: Error) => {
  logger.error('UNCAUGHT EXCEPTION', {
    error,
  });
});


const gracefulShutdown = async (signal: string) => {
  logger.info(`Received ${signal}, shutting down gracefully`);

  if (app) {
    await app.shutdown();
  }

  process.exit(0);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Initialize and start the application: the API backend, or with TRANSFORMER_ONLY only the
// transformer (transformer.ts). Loaded on demand, so a transformer never loads the API.
let app: { shutdown(): Promise<void> };

async function startServer() {
  try {
    if (config.transformerOnly) {
      const { Transformer } = await import('./transformer.js');
      const transformer = new Transformer();
      app = transformer;
      await transformer.listen();
      return;
    }
    assertJwtSecretConfigured();
    initTextHashKey();
    const { App } = await import('./app.js');
    const api = new App();
    app = api;
    await api.listen();
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
