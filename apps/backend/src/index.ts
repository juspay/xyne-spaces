import './profiling.js';
import '@/queues/jobScopeHooks';
import '@/services/redisFactory';
import '@/services/otel/queueMetrics';
import { App } from './app.js';
import { mtlsKeysReady } from '@/claw/jwt';
import { mtlsPasswordKeyReady } from '@/services/mtlsPasswordBox';
import { config } from '@/config/env';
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
    // Not a reason to stop: only device certificates need these keys.
    if (config.mtlsService.url && !mtlsKeysReady()) {
      logger.error('[MTLS] MTLS_SPACES_PRIVATE_KEY or MTLS_SERVICE_PUBLIC_KEYS is missing or not valid: calls to or from the mTLS service will fail');
    }
    if (config.mtlsService.url && !mtlsPasswordKeyReady()) {
      logger.error('[MTLS] MTLS_PASSWORD_PRIVATE_KEY is missing or has a key that is not valid: email sign-in on the mTLS enrollment site can fail');
    }
    app = new App();
    await app.listen();
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
