import type { Request } from 'express';

export interface DeviceCertificateMismatch {
  /** Null when the certificate names nobody. */
  certificateEmail: string | null;
  /** No readable certificate came with the request. */
  missing: boolean;
}

/**
 * Why the request's device certificate is not the session user's, or null when it is. Always null here; the private
 * build supplies its own file with the same export.
 */
export function deviceCertificateMismatch(_req: Request, _userEmail: string): DeviceCertificateMismatch | null {
  return null;
}
