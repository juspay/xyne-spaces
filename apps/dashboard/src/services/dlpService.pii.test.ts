import { describe, expect, it, vi } from 'vitest';

vi.mock('./clients/apiClient', () => ({ apiInstance: {} }));

const { accessRequestErrorOutcome, unshareFailure } = await import('./dlpService');

describe('C7: error answers of a request for access', () => {
  it('maps each code to what the form shows', () => {
    expect(accessRequestErrorOutcome(400, 'REASON_HAS_PII')).toBe('reason_has_pii');
    expect(accessRequestErrorOutcome(503, 'DLP_UNAVAILABLE')).toBe('unavailable');
    expect(accessRequestErrorOutcome(503, undefined)).toBe('unavailable');
    expect(accessRequestErrorOutcome(429, 'RATE_LIMITED')).toBe('rate_limited');
    expect(accessRequestErrorOutcome(400, 'REASON_REQUIRED')).toBe('failed');
    expect(accessRequestErrorOutcome(undefined, undefined)).toBe('failed');
  });
});

describe('C8: a failed removal of a share', () => {
  it('a share that is already gone counts as done', () => {
    expect(unshareFailure('GRANT_NOT_FOUND')).toBe('done');
  });
  it('tells a refusal from any other failure', () => {
    expect(unshareFailure('CANNOT_UNSHARE')).toBe('forbidden');
    expect(unshareFailure(undefined)).toBe('failed');
    expect(unshareFailure('SOMETHING_ELSE')).toBe('failed');
  });
});
