import Bull from 'bull';
import { IngestionStatus } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { VespaJob } from '@/zero/vespa-injection/core/types';
import { config } from '@/config/env';
import {
	invalidVespaFileJobReason,
	processVespaFileJob,
	processVespaFileJobInWorkspace,
	updateVespaFileCollectionItemStatus,
} from '@/bypassAcl/workerServices';
import { recordAccessRefreshFailure } from '@/services/otel/vespaMetrics';
import { isAccessUpdate } from '@/zero/vespa-injection/core/accessUpdate';

export class VespaFileWorker {
	private queue: Bull.Queue<VespaJob> | null = null;
	private isInitialized = false;
	private isInitializing = false;
	async initialize(): Promise<void> {
		// Prevent concurrent initialization attempts
		if (this.isInitialized || this.isInitializing) {
			return;
		}

		this.isInitializing = true;

		try {
			// Redis configuration from environment
			const redisConfig = {
				host: config.redis.host,
				port: config.redis.port,
				maxRetriesPerRequest: 3,
				...(config.redis.password && { password: config.redis.password }),
				...(config.redis.tls && {
					tls: {
						rejectUnauthorized: false
					}
				})
			};

			// File worker connects to the file-specific queue
			const queueName = config.vespa.fileQueueName;
			this.queue = new Bull<VespaJob>(queueName, {
				redis: redisConfig,
				defaultJobOptions: {
					attempts: 3,
					backoff: {
						type: 'exponential',
						delay: 2000,
					},
					removeOnComplete: 1000,
					removeOnFail: 5000,
				},
				settings: {
					stalledInterval: 30 * 1000,
					maxStalledCount: 1,
				}
			});

			logger.info(`[VESPA_FILE_WORKER] Connected to ${queueName} queue`);

			// Setup the worker to process jobs
			this.setupWorker();

			this.isInitialized = true;
		} catch (error) {
			logger.error('[VESPA_FILE_WORKER] Failed to initialize worker:', error);
			this.isInitialized = false;
		} finally {
			this.isInitializing = false;
		}
	}

	/**
	 * Start the worker
	 */
	async start(): Promise<void> {
		if (!this.isInitialized) {
			await this.initialize();
		}
		if (!this.isInitialized) {
			throw new Error('[VESPA_FILE_WORKER] Failed to initialize queue consumer');
		}
		logger.info('[VESPA_FILE_WORKER] VespaFileWorker started successfully');
	}

	/**
	 * Set up the worker to process jobs
	 */
	private setupWorker(): void {
		if (!this.queue) {
			logger.error('[VESPA_FILE_WORKER] Cannot setup worker - queue is not available');
			return;
		}

		// Process file jobs with configured concurrency (default: 1 for heavy operations)
		const concurrency = config.vespa.fileWorkerConcurrency;
		this.queue.process('*', concurrency, async (job) => {
			// Runs in the file's own workspace when the job names it.
			const workspaceId = job.data.workspaceId;
			if (!workspaceId) return processVespaFileJob(job);
			return processVespaFileJobInWorkspace(workspaceId, job);
		});

		// Event: Job completed
		this.queue.on('completed', (job) => {
			logger.info(
				`[VESPA_FILE_WORKER] Job ${job.id} completed: ${job.data.schema}/${job.data.docId}`
			);
		});

		// Event: Job failed
		this.queue.on('failed', async (job, err) => {
			if (invalidVespaFileJobReason(job.data)) {
				return;
			}

			// After max retries the job stays in Bull's failed set (bounded by removeOnFail);
			// a feed's collection item is marked FAILED so the UI stops showing it as processing.
			// An update or a delete leaves the status as it is: the file's content is still indexed.
			if (job.attemptsMade >= (job.opts.attempts || 3)) {
				if (job.data.jobType === 'feed') {
					await updateVespaFileCollectionItemStatus(job.data.docId, job.data.app, IngestionStatus.FAILED);
				} else if (isAccessUpdate(job.data)) {
					recordAccessRefreshFailure('job');
				}
				logger.warn(
					`[VESPA_FILE_WORKER] Job ${job.id} (${job.data.schema}/${job.data.docId}) failed after ${job.attemptsMade} attempts: ${err.message}`
				);
			}
		});
	}

	/**
	 * Get worker statistics
	 */
	async getStats(): Promise<{ queue: any }> {
		if (!this.queue) {
			return {
				queue: {
					waiting: 0,
					active: 0,
					completed: 0,
					failed: 0,
					delayed: 0,
					total: 0,
				},
			};
		}

		const [waiting, active, completed, failed, delayed] = await Promise.all([
			this.queue.getWaitingCount(),
			this.queue.getActiveCount(),
			this.queue.getCompletedCount(),
			this.queue.getFailedCount(),
			this.queue.getDelayedCount(),
		]);

		return {
			queue: {
				waiting,
				active,
				completed,
				failed,
				delayed,
				total: waiting + active + completed + failed + delayed,
			},
		};
	}

	/**
	 * Gracefully shutdown the worker
	 */
	async shutdown(): Promise<void> {
		logger.info('[VESPA_FILE_WORKER] Shutting down...');
		if (this.queue) {
			await this.queue.close();
		}
		logger.info('[VESPA_FILE_WORKER] ✓ Shutdown complete');
	}
}

// Export singleton instance
export const vespaFileWorker = new VespaFileWorker();