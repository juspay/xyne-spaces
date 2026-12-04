import { z } from 'zod';

/**
 * A body the handler reads and checks itself (its own defaults and 400s, as before the move), so
 * every key is kept here and the values are as loosely typed as Express gave them. Migration
 * bodies are admin settings, ids, mappings and multipart form fields: nothing a client encrypts.
 */
export const openBody = z.record(z.string(), z.any());

/**
 * A run result, preview or job record that belongs to a migration service: any JSON object, every
 * key kept (nothing is stripped), typed as `object` so the services' own interfaces fit as they are.
 */
export const serviceObject = z.looseObject({}) as unknown as z.ZodType<object>;

/** A job's id in the path. */
export const jobIdParams = z.object({ jobId: z.string().min(1, 'jobId is required') });
