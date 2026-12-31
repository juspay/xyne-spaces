import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockDownload = jest.fn<(callId: string) => Promise<{ data: string }>>();

jest.mock('@/src/services/Call/callService', () => ({
  callService: { downloadTranscript: (callId: string) => mockDownload(callId) },
}));

import {
  clearTranscriptCache,
  fetchTranscript,
  getCachedTranscript,
} from '@/src/components/chat/call-transcript-card/utils';

describe('transcript cache', () => {
  beforeEach(() => {
    clearTranscriptCache();
    mockDownload.mockReset();
  });

  it('forgets every transcript when cleared at sign-out', async () => {
    mockDownload.mockResolvedValue({ data: 'secret plans' });
    await fetchTranscript('c1');
    expect(getCachedTranscript('c1')).toBe('secret plans');

    clearTranscriptCache();

    expect(getCachedTranscript('c1')).toBeUndefined();
  });

  it('does not keep a transcript that arrives after sign-out', async () => {
    let resolve!: (value: { data: string }) => void;
    mockDownload.mockReturnValue(new Promise(r => (resolve = r)));
    const request = fetchTranscript('c1');

    clearTranscriptCache();
    resolve({ data: 'late text' });

    await expect(request).rejects.toThrow();
    expect(getCachedTranscript('c1')).toBeUndefined();
  });
});
