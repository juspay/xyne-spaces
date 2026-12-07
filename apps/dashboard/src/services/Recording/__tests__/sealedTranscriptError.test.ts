import { AxiosError, type AxiosResponse } from 'axios';
import { describe, expect, it } from 'vitest';
import { isTranscriptSealedError } from '../sealedTranscriptError';

const sealedBody = { success: false, error: 'TRANSCRIPT_SEALED' };

describe('isTranscriptSealedError', () => {
  it("matches apiInstance's rejection (a plain Error with status and responseData)", () => {
    const err = Object.assign(new Error('TRANSCRIPT_SEALED'), {
      status: 409,
      responseData: sealedBody,
    });
    expect(isTranscriptSealedError(err)).toBe(true);
  });

  it('matches a bare AxiosError', () => {
    const response = { status: 409, data: sealedBody } as AxiosResponse;
    expect(
      isTranscriptSealedError(new AxiosError('x', '409', undefined, undefined, response)),
    ).toBe(true);
  });

  it('does not match other errors', () => {
    expect(
      isTranscriptSealedError(
        Object.assign(new Error('x'), { status: 409, responseData: { error: 'OTHER' } }),
      ),
    ).toBe(false);
    expect(
      isTranscriptSealedError(
        Object.assign(new Error('x'), { status: 404, responseData: sealedBody }),
      ),
    ).toBe(false);
    expect(isTranscriptSealedError(null)).toBe(false);
  });
});
