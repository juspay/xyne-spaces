import { roomActor } from '@/src/machines/roomMachine';
import { callKitService } from '@/src/services/CallKitService';
import { callRuntimeNativeService } from '@/src/services/CallRuntimeNativeService';
import { getRecordingState, sendRecordingAction } from '@/src/stores/recordingStore';

/** Long enough for the room to say goodbye, short enough not to hold up signing out. */
const LEAVE_TIMEOUT_MS = 3_000;

/**
 * Signing out ends the call and the recording that belong to the account leaving.
 * Neither would stop by itself: the room stays joined, the microphone on, and a
 * recording keeps sending audio under the old account.
 *
 * Covers a call that is still being set up as well as one in progress (the room
 * machine leaves from any of those steps, and the call engine cancels a join that
 * is under way), and a recording that is still starting.
 */
export async function endCallAndRecordingOnSignOut(): Promise<void> {
  if (!roomActor.getSnapshot().matches('idle')) {
    roomActor.send({ type: 'DISCONNECT' });
  }

  // The system call screen (CallKit / CallKeep), so no call is left showing.
  void callKitService.endCall();

  if (getRecordingState().status !== 'idle') {
    sendRecordingAction({ type: 'reset' });
  }

  await Promise.race([
    callRuntimeNativeService.disconnect(),
    new Promise<void>(resolve => setTimeout(resolve, LEAVE_TIMEOUT_MS)),
  ]);
}
