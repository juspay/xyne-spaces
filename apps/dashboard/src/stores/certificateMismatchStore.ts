/**
 * The backend's 403 `CERTIFICATE_USER_MISMATCH` (middleware/auth.ts): this device's mTLS certificate belongs to
 * another account than the signed-in one. Every transport reports its responses here; the first one shows
 * CertificateMismatchScreen. Imports nothing, so apiClient.ts and utils/logger.ts can both use it.
 */
export interface CertificateMismatch {
  /** The certificate's account, null when it names none. */
  certificateEmail: string | null;
  userEmail: string | null;
}

let mismatch: CertificateMismatch | null = null;
const listeners = new Set<() => void>();

export function noteCertificateMismatch(status: number | undefined, body: unknown): void {
  if (mismatch || status !== 403 || typeof body !== 'object' || body === null) return;
  const data = body as { code?: unknown; certificateEmail?: unknown; userEmail?: unknown };
  if (data.code !== 'CERTIFICATE_USER_MISMATCH') return;
  mismatch = {
    certificateEmail: typeof data.certificateEmail === 'string' ? data.certificateEmail : null,
    userEmail: typeof data.userEmail === 'string' ? data.userEmail : null,
  };
  for (const listener of listeners) listener();
}

export function getCertificateMismatch(): CertificateMismatch | null {
  return mismatch;
}

export function subscribeCertificateMismatch(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function clearCertificateMismatch(): void {
  mismatch = null;
  for (const listener of listeners) listener();
}
