import { describe, expect, it } from 'vitest';
import { dlpErrorCode, dlpErrorStatus } from '../dlpError';

/** An error as the API client rejects with: a plain Error with `status` and `responseData`. */
const clientError = (status: number, responseData?: unknown): Error =>
  Object.assign(new Error('Request failed'), { status, responseData });

describe('dlpErrorCode / dlpErrorStatus', () => {
  it('reads the code and status of the API client error', () => {
    const error = clientError(409, { error: 'exists', code: 'GRANT_EXISTS' });
    expect(dlpErrorCode(error)).toBe('GRANT_EXISTS');
    expect(dlpErrorStatus(error)).toBe(409);
  });

  it('reads an axios-shaped error too', () => {
    const error = { response: { status: 429, data: { code: 'RATE_LIMITED' } } };
    expect(dlpErrorCode(error)).toBe('RATE_LIMITED');
    expect(dlpErrorStatus(error)).toBe(429);
  });

  it('gives nothing for an error with no body, a body with no code, or a non-error', () => {
    expect(dlpErrorCode(clientError(500))).toBeUndefined();
    expect(dlpErrorCode(clientError(400, { error: 'bad' }))).toBeUndefined();
    expect(dlpErrorCode(clientError(400, { code: 7 }))).toBeUndefined();
    expect(dlpErrorStatus(new Error('network'))).toBeUndefined();
    expect(dlpErrorCode(null)).toBeUndefined();
    expect(dlpErrorStatus('boom')).toBeUndefined();
  });
});
