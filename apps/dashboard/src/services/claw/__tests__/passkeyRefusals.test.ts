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
  it('says that only an admin of the org may do it, whether Claw or the data plane says so, never "no permission"', () => {
    const want = 'Only an admin of your organization can do this, so nothing changed.';
    expect(said(new ClawApiError(403, 'approval: TEST ONLY', 'not-an-org-admin'))).toContain(want);
    expect(said(new HttpError(403, 'not-an-org-admin'))).toContain(want);
  });

  it('says that the passkey was asked for something else, wherever this browser finds out', () => {
    expect(said(new HttpError(400, 'challenge-not-bound'))).toBe(CHALLENGE_NOT_BOUND_TEXT);
    expect(new ClawDeviceSigningError('challenge-not-bound').message).toBe(
      CHALLENGE_NOT_BOUND_TEXT,
    );
    expect(FAILURE_TEXT['challenge-not-bound'].text).toBe(CHALLENGE_NOT_BOUND_TEXT);
  });
});
