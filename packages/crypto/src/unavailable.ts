/** This build ships without client encryption: every operation that would need it throws this. */
export class CryptoUnavailableError extends Error {
  constructor(operation: string) {
    super(`${operation}: client encryption is not available in this build`);
    this.name = 'CryptoUnavailableError';
  }
}

export function unavailable(operation: string): never {
  throw new CryptoUnavailableError(operation);
}
