import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockInfo = jest.fn((_event: string, _fields: Record<string, unknown>) => {});

jest.mock('@/src/utils/logger', () => ({
  logger: {
    info: (event: string, fields: Record<string, unknown>) => mockInfo(event, fields),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import { callLogRef, logCallAction } from '@/src/services/Call/callActionLog';

describe('logCallAction', () => {
  beforeEach(() => {
    mockInfo.mockClear();
  });

  it('never sends the call id, which is the join link', () => {
    logCallAction('mic_pressed', { callId: 'join-abc-123', source: 'ongoing_banner' });

    const fields = mockInfo.mock.calls[0]?.[1] ?? {};
    expect(JSON.stringify(fields)).not.toContain('join-abc-123');
    expect(fields).toMatchObject({ action: 'mic_pressed', source: 'ongoing_banner' });
    expect(fields['callRef']).toBe(callLogRef('join-abc-123'));
  });

  it('gives one call the same reference, and another call a different one', () => {
    expect(callLogRef('a')).toBe(callLogRef('a'));
    expect(callLogRef('a')).not.toBe(callLogRef('b'));
    expect(callLogRef('a')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('leaves out callRef when there is no call', () => {
    logCallAction('end_pressed', { callId: undefined });
    expect(mockInfo.mock.calls[0]?.[1]).not.toHaveProperty('callRef');
    expect(mockInfo.mock.calls[0]?.[1]).not.toHaveProperty('callId');
  });
});
