import type { Request } from 'express';

/**
 * When the request's device certificate belongs to someone other than the session user: the certificate's email
 * (null if it has none). Always null here; the private build supplies its own file with the same export.
 */
export function deviceCertificateMismatch(_req: Request, _userEmail: string): { certificateEmail: string | null } | null {
  return null;
}
