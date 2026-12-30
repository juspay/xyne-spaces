/** Force end: never on a recording that is still running, which has no LiveKit room to find. */
import type { DbCall } from '@/database/db';

const listRooms = jest.fn().mockResolvedValue([]);
const endOrphanedCall = jest.fn();
jest.mock('@/services/liveKitService', () => ({ livekitService: { listRooms } }));
jest.mock('@/services/callSideEffectService', () => ({ callSideEffectService: { endOrphanedCall } }));
jest.mock('@/services/callAdminAccessService', () => ({ CallAdminError: class extends Error {} }));
jest.mock('@/controllers/noteTakerWebhookController', () => ({}));
jest.mock('@/database/repositories/callRepository', () => ({
  isSocketRecording: (call: { metadata?: { transport?: string } | null }) => call.metadata?.transport === 'socket',
}));
// The package root is its ESM build, which jest cannot load; the enums come from their source.
jest.mock('@xyne/shared', () => jest.requireActual('@xyne/shared/zero/types'));
// Not used by forceEnd.
jest.mock('@/database/client', () => ({}));
jest.mock('@/database/acl', () => ({}));
jest.mock('@/database/repositories', () => ({}));
jest.mock('@/utils/logger', () => ({}));
jest.mock('@/utils/distributedLock', () => ({}));
jest.mock('@/utils/callTypeUtils', () => ({}));
jest.mock('@/utils/transcriptUnlink', () => ({}));
jest.mock('@/utils/summaryGenerationLock', () => ({}));
jest.mock('@/queues/vespaQueue', () => ({}));
jest.mock('@/vespa/src/types', () => ({}));
jest.mock('@/services/recurringCallService', () => ({}));
jest.mock('@/services/scheduledCallNotificationService', () => ({}));
jest.mock('@/services/transcriptService', () => ({}));
jest.mock('@/services/notificationService', () => ({}));
jest.mock('@/services/noteTakerTranscriptService', () => ({}));
jest.mock('@/services/callDocumentService', () => ({}));
jest.mock('@/services/detailedSummaryFailureLog', () => ({}));
jest.mock('@/services/callVespaQueue', () => ({}));
jest.mock('@/queues/callCalendarPushQueue', () => ({}));
jest.mock('@/utils/callParticipantCountUtils', () => ({}));

import { callAdminService } from '@/services/callAdminService';

const call = (metadata: object | null, minutesSilent: number): DbCall =>
  ({ externalId: 'c', metadata, lastActivityAt: new Date(Date.now() - minutesSilent * 60_000) }) as unknown as DbCall;

it('refuses a socket recording that is alive, and ends an abandoned one or a call without a room', async () => {
  await expect(callAdminService.forceEnd(call({ transport: 'socket' }, 1))).rejects.toThrow('still running');
  expect(endOrphanedCall).not.toHaveBeenCalled();
  await callAdminService.forceEnd(call({ transport: 'socket' }, 6));
  await callAdminService.forceEnd(call(null, 1));
  expect(endOrphanedCall).toHaveBeenCalledTimes(2);
});
