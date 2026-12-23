import axios from 'axios';
import { API_BASE_URL } from '../../config';

/** Ends the server session; failures are ignored, the login page follows either way. */
export async function endServerSession(): Promise<void> {
  await axios
    .post(
      `${API_BASE_URL}/auth/logout`,
      { signOut: true },
      { withCredentials: true, headers: { accept: 'application/json' } },
    )
    .catch(() => undefined);
}
