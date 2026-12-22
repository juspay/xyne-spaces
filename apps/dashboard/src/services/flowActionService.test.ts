import { describe, expect, it, vi } from 'vitest';

vi.mock('./clients/apiClient', () => ({ apiInstance: { post: vi.fn() } }));

import { canResendRefusedRun, isRunApprovalRefusal } from './flowActionService';

const error = (message: string): Parameters<typeof isRunApprovalRefusal>[0] => ({
  type: 'error',
  message,
});

describe('canResendRefusedRun', () => {
  const card = (actionType: string): Parameters<typeof canResendRefusedRun>[0] =>
    ({ data: { actionType } }) as unknown as Parameters<typeof canResendRefusedRun>[0];

  it('is only the Brain card: an agent-call card uses up its click before the run is refused', () => {
    expect(canResendRefusedRun(card('brain-build'))).toBe(true);
    expect(canResendRefusedRun(card('agent-call'))).toBe(false);
    expect(canResendRefusedRun(card('write'))).toBe(false);
  });
});

describe('isRunApprovalRefusal', () => {
  it('is a run refused for this browser, however the card words it', () => {
    expect(isRunApprovalRefusal(error('Could not start the build. approval-required'))).toBe(true);
    expect(isRunApprovalRefusal(error('approval-required'))).toBe(true);
  });

  it('is not another failure, or an answer that only mentions it', () => {
    expect(isRunApprovalRefusal(error('Could not start the build. HTTP 503'))).toBe(false);
    expect(isRunApprovalRefusal(error('approval-required runs are off'))).toBe(false);
    expect(isRunApprovalRefusal({ type: 'ack', message: 'approval-required' })).toBe(false);
  });
});
