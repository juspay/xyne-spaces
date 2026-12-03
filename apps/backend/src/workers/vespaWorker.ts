import Bull from 'bull';
import vespaClient from '@/vespa/client';
import { sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { logger } from '@/utils/logger';
import { InsertDocument, samTranscriptSchema, VespaSchema } from '@/vespa/src/types';
import { VespaJob, VespaJobType } from '@/zero/vespa-injection/core/types';
import { fetchDataBySchema, mapBySchema } from '@/zero/vespa-injection/core/mapper';
import { vespaPostIngestHooks } from './vespaPostIngestHooks';
import { config } from '@/config/env';
import { validateVespaJob } from '@/zero/vespa-injection/core/jobValidation';
import { handledByOrchestrator, handOffToOrchestrator } from '@/services/indexing/orchestratorHost';

/**
 * The workspace a document's encrypted twins go under: the mapped document's own workspaceId, else its source row's
 * (tickets and messages have no workspaceId field in Vespa, only channelRef). Sent to the encryption gateway so it
 * need not read Vespa to find it; undefined leaves the gateway to find it.
 */
const workspaceOf = (...sources: unknown[]): string | undefined => {
	for (const source of sources) {
		const workspaceId = (source as { workspaceId?: unknown } | null | undefined)?.workspaceId;
		if (typeof workspaceId === 'string' && workspaceId) return workspaceId;
	}
	return undefined;
};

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
						rejectUnauthorized: false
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
			return this.processJob(job);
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
	 * Summarize a mapped document for logging purposes
	 */
	private summarizeMappedDoc(data: Record<string, unknown>): Record<string, unknown> {
		const summary: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(data ?? {})) {
			if (value === null || value === undefined) {
				summary[key] = null;
			} else if (Array.isArray(value)) {
				summary[key] = `[${value.length} items]`;
			} else if (typeof value === 'string') {
				summary[key] = value.length > 120 ? `<${value.length} chars>` : value;
			} else if (typeof value === 'object') {
				summary[key] = `{${Object.keys(value).length} keys}`;
			} else {
				summary[key] = value;
			}
		}
		return summary;
	}

	/**
	 * Process a single job from the queue
	 */
	private async processJob(job: Bull.Job<VespaJob>): Promise<any> {
		const invalidReason = validateVespaJob(job.data, { allowFileSchema: false });
		if (invalidReason) {
			logger.warn(`[VESPA_WORKER] Rejected job ${job.id} (${job.name}): ${invalidReason}`);
			await job.discard();
			throw new Error(`Rejected invalid Vespa job: ${invalidReason}`);
		}

		const { schema, docId, jobType, app } = job.data;

		if (handledByOrchestrator(job.data)) {
			logger.info(`[VESPA_WORKER] Handing ${jobType} ${schema}/${docId} to the indexing orchestrator (Job ID: ${job.id})`);
			return handOffToOrchestrator(job);
		}

		logger.info(
			`[VESPA_WORKER] Processing ${jobType} job for ${schema}/${docId} (Job ID: ${job.id}, Job Name: ${job.name})`
		);

		try {
			let mappedData: InsertDocument | Partial<InsertDocument>;
			let writeWorkspaceId: string | undefined;

			const isSamTranscript = schema === samTranscriptSchema;
			const preTransformedData = job.data.data;

			if (jobType === 'delete') {
				mappedData = {};
			} else if (isSamTranscript) {
				if (!preTransformedData) {
					throw new Error(`SAM transcript job ${job.id} is missing pre-transformed data. Expected job.data.data to be populated.`);
				}
				logger.info(`[VESPA_WORKER] Using pre-transformed data for SAM transcript ${docId}`);
				mappedData = preTransformedData as InsertDocument;
				writeWorkspaceId = workspaceOf(mappedData);
			} else if (jobType === 'update' && job.data.fields?.length) {
				// Field-scoped update: build the full document the same way a 'feed' would,
				// then only keep the requested fields for the partial Vespa update.
				logger.info(`[VESPA_WORKER] Fetching data from database for field-scoped update ${schema}/${docId}: [${job.data.fields.join(', ')}]`);
				const rawData = await fetchDataBySchema(schema, docId, app);
				if (!rawData) {
					throw new Error(`Data not found for ${schema}/${docId}`);
				}
				const fullDoc = await mapBySchema(schema, rawData, 'feed', app, job.data.workspaceId, job.data.orgId);
				writeWorkspaceId = workspaceOf(fullDoc, rawData);
				mappedData = Object.fromEntries(
					job.data.fields
						.filter((field) => field in fullDoc)
						.map((field) => [field, (fullDoc as Record<string, unknown>)[field]])
				) as Partial<InsertDocument>;
			} else {
				// feed or update: fetchAndMapBySchema's two steps, keeping the row, whose workspaceId goes with the write
				logger.info(`[VESPA_WORKER] Fetching data from database for ${schema}/${docId}`);
				const rawData = await fetchDataBySchema(schema, docId, app);
				if (!rawData) {
					throw new Error(`Data not found for ${schema}/${docId}`);
				}
				mappedData = await mapBySchema(schema, rawData, jobType, app, job.data.workspaceId, job.data.orgId);
				writeWorkspaceId = workspaceOf(mappedData, rawData);
			}

			// What we are about to send to Vespa, so an indexed document can be compared
			// against what the mapper actually produced.
			if (config.deskTicketDebug && jobType !== 'delete') {
				logger.info('[VESPA_WORKER] mapped document', {
					jobId: job.id,
					schema,
					docId,
					workspaceId: job.data.workspaceId ?? null,
					mapped: this.summarizeMappedDoc(mappedData as Record<string, unknown>),
				});
			}

			// With client encryption on, extracted file chunks are the encryption service's ciphertext:
			// re-encrypted to the Vespa gateway, which opens them before hashing (no call without any).
			if (jobType !== 'delete') mappedData = await sealForVespaGateway(mappedData, { required: false });

			const handlers: Record<VespaJobType, () => Promise<void>> = {
				feed: () => this.handleFeed(schema, mappedData as InsertDocument, writeWorkspaceId),
				update: () => this.handleUpdate(docId, schema, mappedData as InsertDocument, job.data.create, writeWorkspaceId),
				delete: () => this.handleDelete(schema, docId),
			}
			const handler = handlers[jobType];
			if (!handler) {
				throw new Error(`Unknown job type: ${jobType}`);
			}

			await handler();

			void vespaPostIngestHooks
				.run({ schema, docId, jobType, mappedData, userId: job.data.userId })
				.catch((error) => {
					logger.error('[VESPA_WORKER] Post-ingest hook failed', {
						schema,
						docId,
						jobType,
						error: error,
					});
				});
		} catch (error) {
			logger.error(`[VESPA_WORKER] Failed to process ${jobType} for ${schema}/${docId}:`, error);
			throw error;
		}
	}

	private async handleFeed(
		schema: VespaSchema,
		data: InsertDocument,
		workspaceId?: string,
	): Promise<void> {
		logger.info(`[Vespa-Worker]: queue ${schema} insert ${schema}/${data.docId}`);
		const [result] = await vespaClient.crudService.insert([data], schema, { workspaceId });
		if (!result.success) {
			throw new Error(`Failed to insert ${data.docId}: ${result.error}`);
		}
	}

	private async handleUpdate(
		docId: string,
		schema: VespaSchema,
		data: Partial<InsertDocument>,
		create?: boolean,
		workspaceId?: string,
	): Promise<void> {
		logger.info(`[Vespa-Worker]: queue ${schema} update ${schema}/${docId}`);
		// create=true upserts a missing doc (used for user docs); undefined keeps the
		// default partial-update behaviour for every other schema.
		const [result] = await vespaClient.crudService.update(
			[{ docId, fields: data, workspaceId }],
			schema,
			create ? { create: true } : undefined,
		);
		if (!result.success) {
			throw new Error(`Failed to update ${docId}: ${result.error}`);
		}
	}

	private async handleDelete(schema: VespaSchema, docId: string): Promise<void> {
		logger.info(`[Vespa-Worker]: queue ${schema} delete ${schema}/${docId}`);
		await vespaClient.crudService.delete(docId, schema);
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
