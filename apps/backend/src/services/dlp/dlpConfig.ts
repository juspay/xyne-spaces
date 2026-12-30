// DLP settings. Four things are per workspace and live in `dlp_workspace_settings`: the mode,
// the email domains that are not hidden, the country a phone number without a country code is
// read in, and whether card numbers are removed. The rest is the same for every workspace and is
// in code: the PII types and the default reveal roles (types.ts). Nothing on the DLP path reads a
// feature-flag service.
//
// A settings row is written only by writeDlpSettings (the settings route, a DLP admin). A
// workspace with no row has DLP off. A read that fails throws: no caller takes a default for it.
import { readDlpWorkspaceSettings } from '@/bypassAcl/dlpServices';
import { db } from '@/database/client';
import { DLP_MODES, dlpConfigured, type DlpMode } from './types';

export interface DlpWorkspaceSettings {
  mode: DlpMode;
  allowEmailDomains: string[];
  /** Two upper-case letters, e.g. `IN`. */
  defaultCountry: string;
  redactCards: boolean;
}

/** What a workspace with no settings row has. The same values are the table's column defaults. */
const NO_SETTINGS: DlpWorkspaceSettings = { mode: 'off', allowEmailDomains: [], defaultCountry: 'IN', redactCards: true };

export { dlpConfigured };

const isMode = (value: unknown): value is DlpMode => (DLP_MODES as readonly unknown[]).includes(value);

/** The settings of a workspace, read now. No row is `off`. Throws when the read fails or the row holds a mode that does not exist. */
export async function dlpSettingsOf(workspaceId: string): Promise<DlpWorkspaceSettings> {
  if (!dlpConfigured()) {
    return { ...NO_SETTINGS };
  }
  const row = await readDlpWorkspaceSettings(workspaceId);
  if (!row) {
    return { ...NO_SETTINGS };
  }
  if (!isMode(row.mode)) {
    throw new Error('DLP settings: the stored mode is not one of off, audit, enforce');
  }
  return { mode: row.mode, allowEmailDomains: row.allowEmailDomains, defaultCountry: row.defaultCountry, redactCards: row.redactCards };
}

const MODE_CACHE_MS = 30_000;
const modeCache = new Map<string, { mode: DlpMode; at: number }>();

/**
 * The workspace's mode only: the check every write hook makes, so it is kept for 30 seconds (a
 * mode change reaches the write path within that time). Throws when the read fails.
 */
export async function dlpModeOf(workspaceId: string): Promise<DlpMode> {
  if (!dlpConfigured()) {
    return 'off';
  }
  const hit = modeCache.get(workspaceId);
  if (hit && Date.now() - hit.at < MODE_CACHE_MS) {
    return hit.mode;
  }
  const { mode } = await dlpSettingsOf(workspaceId);
  if (modeCache.size > 5000) {
    modeCache.clear();
  }
  modeCache.set(workspaceId, { mode, at: Date.now() });
  return mode;
}

export class DlpSettingsError extends Error {
  constructor(
    readonly status: number,
    readonly code: 'ENCRYPTION_REQUIRED' | 'INVALID_DOMAIN' | 'INVALID_COUNTRY',
    message: string,
  ) {
    super(message);
    this.name = 'DlpSettingsError';
  }
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const MAX_ALLOW_EMAIL_DOMAINS = 50;

/** Lower-cased, trimmed, without a leading `@`, no repeats. Throws INVALID_DOMAIN for anything that is not a domain. */
export function normaliseEmailDomains(domains: readonly string[]): string[] {
  const out = [...new Set(domains.map(domain => domain.trim().toLowerCase().replace(/^@/, '')))];
  if (out.length > MAX_ALLOW_EMAIL_DOMAINS || out.some(domain => !DOMAIN.test(domain))) {
    throw new DlpSettingsError(400, 'INVALID_DOMAIN', `Give at most ${MAX_ALLOW_EMAIL_DOMAINS} email domains, each like example.com`);
  }
  return out;
}

/**
 * The one place a settings row is written. The caller is a DLP admin (the route checks it); the
 * change lands in the audit log through the table's audit config. `audit` and `enforce` are
 * refused where encryption is off: DLP works on stored ciphertext only.
 */
export async function writeDlpSettings(
  caller: { id: string; workspaceId: string },
  next: { mode: DlpMode; allowEmailDomains: readonly string[]; defaultCountry: string; redactCards: boolean },
): Promise<DlpWorkspaceSettings> {
  if (next.mode !== 'off' && !dlpConfigured()) {
    throw new DlpSettingsError(409, 'ENCRYPTION_REQUIRED', 'DLP can be turned on only where encryption is on');
  }
  const allowEmailDomains = normaliseEmailDomains(next.allowEmailDomains);
  if (!/^[A-Z]{2}$/.test(next.defaultCountry)) {
    throw new DlpSettingsError(400, 'INVALID_COUNTRY', 'The country is two upper-case letters, like IN');
  }
  const { mode, defaultCountry, redactCards } = next;
  const data = { mode, allowEmailDomains, defaultCountry, redactCards, updatedBy: caller.id };
  await db.dlpWorkspaceSettings.upsert({ where: { workspaceId: caller.workspaceId }, create: { workspaceId: caller.workspaceId, ...data }, update: data });
  modeCache.delete(caller.workspaceId);
  return { mode, allowEmailDomains, defaultCountry, redactCards };
}
