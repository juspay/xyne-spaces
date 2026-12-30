import { inWorkspace } from './base';
import { runWithScopeParent } from '@/services/scopeContext';
import type { SocketScope } from './websocketServices';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { noteTakerCallRepository } from '@/database/repositories/noteTakerCallRepository';
import { noteTakerWebhookController } from '@/controllers/noteTakerWebhookController';

/**
 * Scribe's recording socket runs outside any HTTP request, so there is no ambient tenant context.
 * Its recorder was authenticated from their access token: every op here runs in their workspace, and
 * names the recording as the record its encryption calls are for.
 */
const forRecording = <T>(externalId: string, op: () => T): T => runWithScopeParent({ kind: 'call', id: externalId }, op);

/** On connect: the recording the socket names, read in the recorder's workspace. */
export function findScribeRecordingData(scope: SocketScope, externalId: string) {
  return forRecording(externalId, () => inWorkspace(['Call'], "scribe recording socket: the recording it streams to, in the recorder's workspace", scope, async () =>
    await repositories.calls.findByExternalId(externalId)));
}

/** On connect: the recorder joins their recording, as the LiveKit webhook does for a room. */
export function activateScribeRecordingData(scope: SocketScope, externalId: string) {
  return forRecording(externalId, () => inWorkspace(['Call', 'CallParticipant'], "scribe recording socket: the recorder joins their own recording", scope, async () =>
    await noteTakerWebhookController.activateRecording(externalId, scope.userId)));
}

/** While it streams: the recording is alive, which the call validation worker cannot ask LiveKit. */
export function touchScribeRecordingData(scope: SocketScope, externalId: string, callRowId: string) {
  return forRecording(externalId, () => inWorkspace(['Call'], "scribe recording socket: the recorder's own recording is alive", scope, async () =>
    await noteTakerCallRepository.touchCallActivity(callRowId, new Date())));
}

/** On connect: the recorder's name, shown with their captions. */
export function findScribeRecorderNameData(scope: SocketScope, externalId: string) {
  return forRecording(externalId, () => inWorkspace(['User'], "scribe recording socket: the recorder's own name", scope, async () =>
    await db.user.findUnique({ where: { id: scope.userId }, select: { displayName: true, name: true } })));
}

/** On stop, or when the recorder does not come back: the recording ends. */
export function finishScribeRecordingData(scope: SocketScope, externalId: string, endedAt?: Date) {
  return forRecording(externalId, () => inWorkspace(['Call', 'CallParticipant'], "scribe recording socket: the recorder's own recording ends", scope, async () =>
    await noteTakerWebhookController.finishRecording(externalId, endedAt)));
}
