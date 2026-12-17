import { TransitKeyUnavailableError, type TransitKeyStore } from './keyring.js';

export const indexedDbTransitKeyStore: TransitKeyStore = {
  getOrCreate: async () => {
    throw new TransitKeyUnavailableError('indexeddb', 'client encryption is not available in this build');
  },
  clear: async () => {},
};
