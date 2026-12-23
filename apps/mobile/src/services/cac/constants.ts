/** Superposition CAC keys used by Lotus. Must match keys defined in Superposition. */
export const CAC_KEYS = {
  lotusUpdateConfig: 'lotus_update_config',
} as const;

export const CAC_QUERY_KEY = 'cac-config';

export const DEFAULT_STALE_TIME_MS = 60_000;

export const UPDATE_PROMPT_DISMISS_KEY = 'lotus.appUpdate.dismissRecord';

/** How long an optional update prompt stays dismissed for the same target version. */
export const UPDATE_PROMPT_SNOOZE_MS = 10_000;
