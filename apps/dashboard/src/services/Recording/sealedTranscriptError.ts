import axios from 'axios';

/**
 * 409 TRANSCRIPT_SEALED: the call's transcript is end-to-end encrypted (opened in the browser).
 * apiInstance's response interceptor rejects with a plain Error carrying `status` and
 * `responseData` (services/clients/apiClient.ts); a bare axios instance rejects with an AxiosError.
 */
export function isTranscriptSealedError(err: unknown): boolean {
  if (axios.isAxiosError(err)) {
    return (
      err.response?.status === 409 &&
      (err.response.data as { error?: string } | undefined)?.error === 'TRANSCRIPT_SEALED'
    );
  }
  if (!err || typeof err !== 'object') return false;
  const { status, responseData } = err as { status?: unknown; responseData?: unknown };
  return (
    status === 409 &&
    (responseData as { error?: unknown } | undefined)?.error === 'TRANSCRIPT_SEALED'
  );
}
