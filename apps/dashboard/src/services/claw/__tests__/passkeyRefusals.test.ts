import { describe, expect, it, vi } from 'vitest';

vi.mock('../../clients/apiClient', () => ({ apiInstance: {} }));
vi.mock('../../../machines/authMachine', () => ({ authActor: { getSnapshot: () => ({}) } }));
vi.mock('../../../utils/logger', () => ({ logger: { warn: vi.fn() }, Event: {} }));
vi.mock('../gitOrgTokenKey', () => ({ GIT_ORG_TOKEN_KEY: null }));

const { CHALLENGE_NOT_BOUND_TEXT, ClawDeviceSigningError } = await import('../clawDevice');
const { HttpError } = await import('../../../../../../packages/xyne-claw-shared/browser/device');
const { ClawApiError } = await import('../clawRequest');
const { sandboxAdminActionErrorText } = await import('../sandboxEnvironmentRequestsService');
const { FAILURE_TEXT } =
  await import('../../../components/ClawDeviceApproval/ClawDeviceApproval.utils');
const said = (error: unknown): string => sandboxAdminActionErrorText(error, 'Approve failed');

describe('why a passkey action was refused, in words', () => {
  it('says that the person is not on the list of approvers, or that there is no list, never "no permission" or "unreachable"', () => {
    const worded = 'approval: TEST ONLY';
    expect(said(new ClawApiError(403, worded, 'not-an-approver'))).toContain(
      "not on this platform's list of people who may do this",
    );
    expect(said(new ClawApiError(503, worded, 'approvers-not-set'))).toContain(
      'has no list of people who may',
    );
  });

  it('says that the passkey was asked for something else, wherever this browser finds out', () => {
    expect(said(new HttpError(400, 'challenge-not-bound'))).toBe(CHALLENGE_NOT_BOUND_TEXT);
    expect(new ClawDeviceSigningError('challenge-not-bound').message).toBe(
      CHALLENGE_NOT_BOUND_TEXT,
    );
    expect(FAILURE_TEXT['challenge-not-bound'].text).toBe(CHALLENGE_NOT_BOUND_TEXT);
  });
});
