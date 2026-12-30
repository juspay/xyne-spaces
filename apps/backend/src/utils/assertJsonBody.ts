import { ContractError } from '@/framework/api';

/**
 * For the sign-in exchanges the desktop and mobile apps call, which set session cookies for
 * whoever owns the code sent. A page on another site can post a form here from a visitor's
 * browser, signing them in as the page's author; it cannot send JSON without a CORS preflight.
 */
export function assertJsonBody(input: { headers: Record<string, unknown> }): void {
  const type = input.headers['content-type'];
  if (typeof type !== 'string' || !type.toLowerCase().startsWith('application/json')) {
    throw new ContractError(415, { success: false, error: 'invalid_request', message: 'The request body must be JSON' });
  }
}
