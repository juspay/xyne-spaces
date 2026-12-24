import './profiling.js';
import '@/services/redisFactory';
import '@/services/otel/queueMetrics';
import { App } from './app.js';
import { describeRejection, logger } from '@/utils/logger';
import { assertJwtSecretConfigured } from '@/services/jwtService';
import { initTextHashKey } from '@/utils/formEntityValueHash';
import { initBrainNameHashing } from '@/services/brain/brainHash';
import { registerBrainCardListener } from '@/services/brain/brainCard';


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

// Initialize and start the application
let app: App;

async function startServer() {
  try {
    assertJwtSecretConfigured();
    initTextHashKey();
    initBrainNameHashing();
    // The API server changes brain inboxes (calls, build results): keep each person's brain card in step.
    registerBrainCardListener();
    app = new App();
    await app.listen();
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
