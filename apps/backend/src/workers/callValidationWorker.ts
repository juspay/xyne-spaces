import { logger } from '@/utils/logger';
import { runCallValidationCycleInEachWorkspace } from '@/bypassAcl/workerServices';

const POLL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Call Validation Worker
 *
 * Runs periodically to validate active calls against LiveKit room state.
 * Automatically ends calls that:
 * - Have no corresponding LiveKit room
 * - Have zero active participants in LiveKit
 *
 * Also sweeps HEADLESS recordings whose detailed summary has been stuck in
 * 'pending' for over an hour, marking them 'failed' so the recording screen
 * offers "Try again" instead of shimmering forever.

 *
 * This replaces the frontend-triggered validateRooms endpoint to avoid
 * unnecessary API calls triggered by participant updates.
 */
export class CallValidationWorker {
  private static instance: CallValidationWorker;
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;

  private constructor() {}

  public static getInstance(): CallValidationWorker {
    if (!CallValidationWorker.instance) {
      CallValidationWorker.instance = new CallValidationWorker();
    }
    return CallValidationWorker.instance;
  }

  public async start(): Promise<void> {
    if (this.intervalId) {
      logger.warn('[CallValidationWorker] Worker already running');
      return;
    }

    logger.info(`[CallValidationWorker] Starting worker (interval: ${POLL_INTERVAL_MS}ms)`);

    // Run immediately on start
    await this.validateActiveCalls();

    // Schedule periodic validation
    this.intervalId = setInterval(() => {
      void this.validateActiveCalls();
    }, POLL_INTERVAL_MS);

    logger.info('[CallValidationWorker] Worker started successfully');
  }

  public stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      logger.info('[CallValidationWorker] Worker stopped');
    }
  }

  private async validateActiveCalls(): Promise<void> {
    // Prevent concurrent executions
    if (this.isRunning) {
      logger.debug('[CallValidationWorker] Validation already in progress, skipping');
      return;
    }

    this.isRunning = true;

    try {
      logger.info('[CallValidationWorker] Starting validation cycle');

      // One workspace at a time, each cycle inside that workspace's scope; the checks run in parallel.
      await runCallValidationCycleInEachWorkspace();

      logger.info('[CallValidationWorker] Validation cycle completed');
    } catch (error) {
      logger.error('[CallValidationWorker] Error during validation cycle:', error);
    } finally {
      this.isRunning = false;
    }
  }
}

export const callValidationWorker = CallValidationWorker.getInstance();
