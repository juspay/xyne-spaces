import type { TransitKeyring } from './keyring.js';

/** Nothing is encrypted in this build: the value comes back as is. */
export async function decryptTransitFields(value: unknown, _keyring: TransitKeyring): Promise<unknown> {
  return value;
}
