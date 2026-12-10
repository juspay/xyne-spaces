import { clearTransitBootstrapSnapshot } from './bootstrapCache';
import { transitKeyStore } from './transitKeyStores';

/**
 * Drops the saved encryption setup and every workspace's transit key pair, so no session starts
 * from an earlier one's: on sign-out, and once a sign-in completes, before its first setup. A
 * workspace switch keeps both.
 */
export async function clearTransitSession(): Promise<void> {
  clearTransitBootstrapSnapshot();
  await transitKeyStore.clear();
}
