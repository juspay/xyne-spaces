// Per-workspace DLP settings, set by Xyne in Superposition (CAC). There is no admin screen.
import { CacConfigService } from '@/services/cacConfigService';
import { config } from '@/config/env';
import { DLP_PII_TYPES } from '@xyne/shared';
import {
  DLP_DEFAULT_REVEAL_ROLES,
  DLP_EGRESS_RESTORE_KINDS,
  type DlpDefaultRevealRole,
  type DlpEgressRestoreKind,
  type DlpMode,
} from './types';

export const DLP_CAC_KEYS = {
  mode: 'dlp.mode',
  types: 'dlp.types',
  defaultCountry: 'dlp.defaultCountry',
  redactCards: 'dlp.redactCards',
  defaultReveal: 'dlp.defaultReveal',
  egressRestore: 'dlp.egressRestore',
  allowEmailDomains: 'dlp.allowEmailDomains',
} as const;

export interface DlpWorkspaceConfig {
  mode: DlpMode;
  types: string[];
  defaultCountry: string;
  redactCards: boolean;
  defaultReveal: DlpDefaultRevealRole[];
  egressRestore: DlpEgressRestoreKind[];
  allowEmailDomains: string[];
}

/** True when the DLP service is configured at all. With it off nothing is enqueued. */
export const dlpConfigured = (): boolean => config.dlp.serviceUrl !== '';

const subset = <T extends string>(value: unknown, all: readonly T[]): T[] =>
  Array.isArray(value) ? all.filter(item => value.includes(item)) : [...all];

const modeFrom = (value: unknown): DlpMode => (value === 'audit' || value === 'enforce' ? value : 'off');

const MODE_CACHE_MS = 30_000;
const modeCache = new Map<string, { mode: DlpMode; at: number }>();

/**
 * The workspace's mode only: the check every enqueue makes, so it is cached for 30 seconds
 * (a mode change reaches the write path within that time).
 */
export async function dlpModeOf(workspaceId: string): Promise<DlpMode> {
  if (!dlpConfigured()) {
    return 'off';
  }
  const hit = modeCache.get(workspaceId);
  if (hit && Date.now() - hit.at < MODE_CACHE_MS) {
    return hit.mode;
  }
  const mode = modeFrom(await CacConfigService.fetch(DLP_CAC_KEYS.mode, { workspaceId }));
  if (modeCache.size > 5000) {
    modeCache.clear();
  }
  modeCache.set(workspaceId, { mode, at: Date.now() });
  return mode;
}

export async function dlpConfigOf(workspaceId: string): Promise<DlpWorkspaceConfig> {
  const ctx = { workspaceId };
  const [mode, types, country, redactCards, defaultReveal, egressRestore, domains] = await Promise.all(
    Object.values(DLP_CAC_KEYS).map(key => CacConfigService.fetch(key, ctx)),
  );
  return {
    mode: dlpConfigured() ? modeFrom(mode) : 'off',
    types: subset(types, DLP_PII_TYPES),
    defaultCountry: typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : 'IN',
    redactCards: redactCards !== false,
    defaultReveal: subset(defaultReveal, DLP_DEFAULT_REVEAL_ROLES),
    egressRestore: subset(egressRestore, DLP_EGRESS_RESTORE_KINDS),
    allowEmailDomains: Array.isArray(domains) ? domains.filter((d): d is string => typeof d === 'string') : [],
  };
}
