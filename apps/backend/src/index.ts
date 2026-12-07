import './profiling.js';
import { App } from './app.js';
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


let shuttingDown = false;
let startup: Promise<void> | undefined;
const gracefulShutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down gracefully`);
  // Includes intake, drain and resource disposal; leave 5s before the 60s pod grace.
  const timer = setTimeout(() => {
    logger.error('Application shutdown deadline exceeded');
    process.exit(1);
  }, 55_000);
  try {
    app?.beginDrain();
    await startup;
    if (app) await app.shutdown();
    clearTimeout(timer);
    process.exit(0);
  } catch (error) {
    logger.error('Application shutdown failed', { error });
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Initialize and start the application
let app: App;

async function startServer() {
  try {
    assertJwtSecretConfigured();
    initTextHashKey();
    app = new App();
    await app.listen();
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startup = startServer();
