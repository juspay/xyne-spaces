import { z } from 'zod';
import { CAC_KEYS, DEFAULT_STALE_TIME_MS } from './constants';

export const PlatformUpdateConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    mode: z.enum(['optional', 'force']).default('optional'),
    minSupportedVersion: z.string().default('0.0.0'),
    latestVersion: z.string().default('0.0.0'),
    latestBuildNumber: z.number().default(0),
    title: z.string().default(''),
    message: z.string().default(''),
    storeUrl: z.string().default(''),
  })
  .prefault({});

export const LotusUpdateConfigSchema = z
  .object({
    android: PlatformUpdateConfigSchema.optional(),
    ios: PlatformUpdateConfigSchema.optional(),
  })
  .prefault({});

/**
 * Registry of known CAC keys → Zod schema + cache policy.
 * Add a new Superposition key here; CacService picks it up with full type inference.
 *
 * `fallback` is stated rather than derived by parsing `{}`, which only ever
 * worked for object schemas. `requireValue` says a missing or malformed
 * payload is a misconfiguration to surface, not a reason to use it.
 */
export const CAC_REGISTRY = {
  [CAC_KEYS.lotusUpdateConfig]: {
    schema: LotusUpdateConfigSchema,
    staleTimeMs: DEFAULT_STALE_TIME_MS,
    fallback: LotusUpdateConfigSchema.parse({}),
    // An absent update config means "no prompt", which is the resting state.
    requireValue: false,
  },
} as const;
