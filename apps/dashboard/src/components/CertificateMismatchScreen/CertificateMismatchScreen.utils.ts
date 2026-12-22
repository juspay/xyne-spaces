import axios from 'axios';
import { API_BASE_URL } from '../../config';

/** The enrollment site sits beside the mTLS app host: app.<domain> -> auth.<domain>. Null elsewhere. */
export function enrollmentUrl(): string | null {
  const { protocol, hostname } = window.location;
  // The second app host has no enrollment site of its own.
  if (hostname === 'app.spaces.xyne.juspay.net') return 'https://auth.juspay.spaces.xyne.ai';
  return hostname.startsWith('app.') ? `${protocol}//auth.${hostname.slice(4)}` : null;
}

/** Ends the server session; failures are ignored, the login page follows either way. */
export async function endServerSession(): Promise<void> {
  await axios
    .post(
      `${API_BASE_URL}/auth/logout`,
      {},
      { withCredentials: true, headers: { accept: 'application/json' } },
    )
    .catch(() => undefined);
}
