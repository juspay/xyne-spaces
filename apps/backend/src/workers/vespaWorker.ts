import Bull from 'bull';
import vespaClient from '@/vespa/client';
import { logger } from '@/utils/logger';
import { VespaJob } from '@/zero/vespa-injection/core/types';
import { config } from '@/config/env';
import { redisTlsOptions } from '@/services/redisTls';
import { validateVespaJob } from '@/zero/vespa-injection/core/jobValidation';
import { processVespaJob, processVespaJobInWorkspace } from '@/bypassAcl/workerServices';

export class VespaWorker {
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
						...redisTlsOptions(),
					}
				})
			};

			// Worker connects to the EXISTING queue created by the API server
			// Multiple Bull instances with the same name share the same Redis queue
			// The API server (vespaBullQueue) is the producer, worker is the consumer
			const queueName = config.vespa.workerQueueName;
			this.queue = new Bull<VespaJob>(queueName, {
				redis: redisConfig,
				defaultJobOptions: {
					attempts: 3,           // Retry failed jobs 3 times
					backoff: {
						type: 'exponential',
						delay: 2000,
					},
					removeOnComplete: 1000,
					removeOnFail: 5000,
				},
				settings: {
					stalledInterval: 30 * 1000,    // 30 seconds
					maxStalledCount: 1,            // Max stalled jobs before failing
				}
			});

			logger.info(`[VESPA_WORKER] Connected to existing ${queueName} queue in Redis`);

			// Setup the worker to process jobs
			this.setupWorker();

			this.isInitialized = true;
		} catch (error) {
			logger.error('[VESPA_WORKER] Failed to initialize worker:', error);
			this.isInitialized = false;
		} finally {
			this.isInitializing = false;
		}
	}

	/**
	 * Start the worker (called explicitly from worker.ts)
	 */
	async start(): Promise<void> {
		// Initialize if not already done
		if (!this.isInitialized) {
			await this.initialize();
		}
		if (!this.isInitialized) {
			throw new Error('[VESPA_WORKER] Failed to initialize queue consumer');
		}

		logger.info('[VESPA_WORKER] VespaWorker started successfully and ready to process jobs');
	}

	/**
	 * Set up the worker to process jobs
	 */
	private setupWorker(): void {
		if (!this.queue) {
			logger.error('[VESPA_WORKER] Cannot setup worker - queue is not available');
			return;
		}

		// One processor for all schemas. VESPA_WORKER_CONCURRENCY (default 1: one job at a time)
		// lets a worker such as the backfill one run several jobs at once; each extra slot is
		// another concurrent DB read and Vespa feed.
		const concurrency = config.vespa.workerConcurrency;
		logger.info(`[VESPA_WORKER] Processing up to ${concurrency} job(s) at a time`);
		this.queue.process('*', concurrency, async (job) => {
			// Runs in the job's workspace when it names one; jobs without one run as before.
			const workspaceId = job.data.workspaceId;
			if (!workspaceId) return processVespaJob(job);
			return processVespaJobInWorkspace(workspaceId, job);
		});

		// Event: Job completed
		this.queue.on('completed', (job) => {
			logger.info(
				`[VESPA_WORKER] Job ${job.id} completed: ${job.data.schema}/${job.data.docId}`
			);
		});

		// Event: Job failed
		this.queue.on('failed', async (job, err) => {

			if (validateVespaJob(job.data, { allowFileSchema: false })) {
				return;
			}

			// After max retries the job stays in Bull's failed set (bounded by removeOnFail).
			if (job.attemptsMade >= (job.opts.attempts || 3)) {
				logger.warn(
					`[VESPA_WORKER] Job ${job.id} (${job.data.schema}/${job.data.docId}) failed after ${job.attemptsMade} attempts: ${err.message}`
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
		logger.info('[VESPA_WORKER] Shutting down VespaWorker...');
		if (this.queue) {
			await this.queue.close();
		}
		await vespaClient.crudService.close();
		logger.info('[VESPA_WORKER] ✓ VespaWorker shut down');
	}
}

// Export singleton instance
export const vespaWorker = new VespaWorker();
