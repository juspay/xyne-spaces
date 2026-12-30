// A failed DLP call. The backend reaches the DLP service only through the encryption service, so
// a failure is the encryption service's error answer, or no answer at all. `code` is safe to log
// and to store in dlp_field_state.lastError: it never holds text, a token or a value.
import { ProviderRequestError } from '@/services/encryption/provider';

export class DlpServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
  ) {
    super(`DLP call failed: ${code}`);
    this.name = 'DlpServiceError';
  }
}

// The encryption service's codes are upper-case (`ENC_DLP_UNAVAILABLE`), the DLP service's lower-case.
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_]{0,48}$/;

/** The workspace's DLP key was destroyed: no scan and no reveal of that workspace can ever succeed. */
export const DLP_KEY_DESTROYED = 'ENC_DLP_KEY_DESTROYED';

/** The error a failed encryption-provider call becomes: its error code when it sent a plain one, else a fixed code. */
export function dlpErrorOf(error: unknown): DlpServiceError {
  if (error instanceof DlpServiceError) {
    return error;
  }
  if (error instanceof ProviderRequestError) {
    const body = error.body as { code?: unknown; error?: { code?: unknown } } | undefined;
    const code = body?.code ?? body?.error?.code;
    return new DlpServiceError(typeof code === 'string' && SAFE_CODE.test(code) ? code : 'encryption_service_error', error.status ?? null);
  }
  const name = error instanceof Error ? error.name : '';
  return new DlpServiceError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'encryption_service_unreachable');
}
