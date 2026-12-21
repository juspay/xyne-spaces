// HTTP client for the DLP service (private repo). The service detects, stores and decrypts; it
// makes no access decision. Never log a request or response body: they hold content, tokens and
// (for reveal and detokenize) values.
import { config } from '@/config/env';

export type DlpErrorCode =
  | 'unauthorized'
  | 'validation'
  | 'workspace_key_destroyed'
  | 'decrypt_failed'
  | 'kms_unavailable'
  | 'internal'
  | 'timeout'
  | 'unreachable'
  | 'not_configured';

/** A failed call. `code` is safe to log and to store in dlp_field_state.lastError. */
export class DlpServiceError extends Error {
  constructor(
    readonly code: DlpErrorCode,
    readonly status: number | null,
  ) {
    super(`DLP service error: ${code}`);
    this.name = 'DlpServiceError';
  }
}

export interface DlpTokenizeRequest {
  workspaceId: string;
  scope: { type: 'CHANNEL' | 'WORKSPACE'; id: string };
  origin: { entityType: string; entityId: string; authorType: 'USER' | 'EXTERNAL' | 'SYSTEM' | 'UNKNOWN'; authorRef: string | null };
  format: 'html' | 'text';
  mode: 'transit' | 'raw';
  content: string;
  dryRun: boolean;
  options: {
    types: string[];
    defaultCountry: string;
    redactCards: boolean;
    allowEmailDomains: string[];
    contextText?: string;
    fingerprint?: boolean;
  };
}
type Counts = Array<{ type: string; count: number }>;
export interface DlpTokenizeResponse {
  changed: boolean;
  content?: string;
  found: Counts;
  suspected: Counts;
  redacted: Counts;
  existingTokens: number;
  invalidTokens: number;
  fingerprint?: string | null;
  partial?: true;
}

export interface DlpRevealRequest {
  workspaceId: string;
  mode: 'transit' | 'raw';
  format: 'html' | 'text';
  content: string;
  tokens: string[];
}
export type DlpRevealResult = { token: string; piiType: string; value: string } | { token: string; error: 'not_present' | 'unknown_token' };

export interface DlpDetokenizeRequest {
  workspaceId: string;
  tokens: string[];
  originChannelId: string;
}
export type DlpDetokenizeResult = { token: string; piiType: string; value: string } | { token: string; error: 'origin_mismatch' | 'unknown_token' };

const KNOWN_CODES = new Set(['unauthorized', 'validation', 'workspace_key_destroyed', 'decrypt_failed', 'kms_unavailable', 'internal']);

/** How long one call to the DLP service may take. */
const DLP_REQUEST_TIMEOUT_MS = 5000;

async function post<T>(path: string, body: unknown, timeoutMs = DLP_REQUEST_TIMEOUT_MS): Promise<T> {
  if (!config.dlp.serviceUrl) {
    throw new DlpServiceError('not_configured', null);
  }
  let res: Response;
  try {
    res = await fetch(`${config.dlp.serviceUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-s2s-key': config.dlp.s2sKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    throw new DlpServiceError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable', null);
  }
  if (!res.ok) {
    const code = await res
      .json()
      .then((json: unknown) => (json as { error?: { code?: unknown } })?.error?.code)
      .catch(() => undefined);
    throw new DlpServiceError(typeof code === 'string' && KNOWN_CODES.has(code) ? (code as DlpErrorCode) : 'internal', res.status);
  }
  return (await res.json()) as T;
}

export const dlpClient = {
  tokenize: (req: DlpTokenizeRequest): Promise<DlpTokenizeResponse> => post('/v1/tokenize', req),
  revealValues: (req: DlpRevealRequest): Promise<{ results: DlpRevealResult[] }> => post('/v1/reveal', req),
  detokenize: (req: DlpDetokenizeRequest, timeoutMs?: number): Promise<{ results: DlpDetokenizeResult[] }> =>
    post('/v1/detokenize', req, timeoutMs),
  // No call destroys a workspace's key: the DLP service has no route for it. It is an operator's
  // script inside that service, so nothing in the backend can make a workspace's values unreadable.
};
