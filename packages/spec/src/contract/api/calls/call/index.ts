import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallRingNotification, MeetingStatus, RecordingType, RingStatus } from '../../../enums.js';
import { guestCallKeyBox, p256PublicKey } from '../credentials.js';
import { recordingEmailContext, recordingSendEmail, recordingSharing } from '../recordings/index.js';
import { callChatMessage } from '../chat/index.js';
import { callExternalInvitees, callTargetUserIds } from '../schedule/index.js';

// ── One call's actions (/calls/:callId/...) ──
// The downloads (files) and the whiteboard (an upload) are in ../index.ts.

const callParams = z.object({ callId: z.string().min(1) });
const done = z.object({ success: z.literal(true) });
const date = z.union([z.date(), z.string()]);
const rows = z.array(z.record(z.string(), z.unknown()));

/** The facts of a call edit's UnreadableString title: emptiness and length checks, and its digest to tell whether it changed. */
export const callTitleEditFacts = {
  title: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength, textDigest: derive.textDigest },
};

/** `/calls/:callId/...` (after every literal `/calls/...` route). Key order is the mount order. */
export const call = route('', {
  /**
   * Edit a SCHEDULED call (title, time, participants); every field is optional. The organizer may
   * change anything; a participant of a DM or group DM call only who is invited.
   */
  update: {
    method: 'POST',
    path: '/:callId/update',
    params: callParams,
    body: z
      .object({
        title: unreadableString().optional(),
        startsAt: z
          .number()
          .refine((val) => val > Date.now(), 'startsAt must be in the future')
          .optional(),
        endsAt: z.number().optional(),
        targetUserIds: callTargetUserIds.optional(),
        channelId: z.string().optional(),
        callUpdatesChannel: z.string().optional(),
        externalInvitees: callExternalInvitees.optional(),
        notifyParticipantsByEmail: z.boolean().optional(),
        // null clears the pinned template (back to LLM selection).
        summaryTemplateId: z.string().trim().min(1).nullable().optional(),
        // Applied to every internal participant; null turns ringing back on, omitted leaves it alone.
        ringNotification: z.enum(CallRingNotification).nullable().optional(),
      })
      .refine((data) => !data.startsAt || !data.endsAt || data.startsAt < data.endsAt, 'endsAt must be after startsAt'),
    sourceToDerived: callTitleEditFacts,
    response: done,
  },
  /** Cancel a SCHEDULED call (organizer only); `notifyParticipantsByEmail=true` also emails the invitees. */
  cancel: {
    method: 'DELETE',
    path: '/:callId',
    params: callParams,
    query: z.object({ notifyParticipantsByEmail: z.string().optional() }),
    response: done,
  },
  /** The call's recording sessions, newest first, minus soft-deleted ones. */
  recordings: {
    method: 'GET',
    path: '/:callId/recordings',
    params: callParams,
    response: z.object({
      success: z.literal(true),
      recordings: z.array(
        z.object({
          id: z.string(),
          name: z.string().nullable(),
          recordingType: z.string(),
          status: z.string(),
          startedAt: date,
          endedAt: date.nullable(),
          durationMs: z.number().nullable(),
        }),
      ),
    }),
  },
  /** Delete one recording session (its starter only). */
  deleteRecording: {
    method: 'POST',
    path: '/:callId/recordings/:recordingId/delete',
    params: z.object({ callId: z.string().min(1), recordingId: z.string().min(1) }),
    response: done,
  },
  /** Invite workspace users to an active call (re-invites those who left). */
  invite: {
    method: 'POST',
    path: '/:callId/invite',
    params: callParams,
    body: z.object({ userIds: z.array(z.string()).min(1) }),
    response: z.object({ success: z.literal(true), invitedCount: z.number(), invitedUserIds: z.array(z.string()) }),
  },
  decline: { method: 'POST', path: '/:callId/decline', params: callParams, response: done },
  /** The callee's device reports it is ringing, or BUSY (twin of the Zero mutator). */
  ringStatus: {
    method: 'POST',
    path: '/:callId/ring-status',
    params: callParams,
    body: z.object({ ringStatus: z.enum([RingStatus.RINGING, RingStatus.BUSY]) }),
    response: done,
  },
  /** Hide a call (or its series) from the caller's calendar; participants only, irreversible. */
  hide: {
    method: 'POST',
    path: '/:callId/hide',
    params: callParams,
    body: z.object({ isSeries: z.boolean().optional() }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      seriesUpdated: z.boolean(),
      instanceCount: z.number(),
    }),
  },
  /** Every participant with their response and user details (the native Participants screen). */
  participants: {
    method: 'GET',
    path: '/:callId/participants',
    params: callParams,
    response: z.object({ success: z.literal(true), participants: rows }),
  },
  /** The in-call chat (call_messages), for the recording page. */
  chatHistory: {
    method: 'GET',
    path: '/:callId/chat-history',
    params: callParams,
    response: z.object({ success: z.literal(true), messages: z.array(callChatMessage), hasExternalMessages: z.boolean() }),
  },
  /** The call's labels (Tag ids or raw text; raw text becomes a Tag); answers the resolved ids. */
  labels: {
    method: 'POST',
    path: '/:callId/labels',
    params: callParams,
    body: z.object({ labels: z.array(z.string().trim().min(1).max(80)).max(50) }),
    response: z.object({ success: z.literal(true), labels: z.array(z.string()) }),
  },
  /** The host removes everyone from the LiveKit room; the webhook ends the call. */
  endForAll: { method: 'POST', path: '/:callId/end-for-all', params: callParams, response: done },
  muteAll: {
    method: 'POST',
    path: '/:callId/mute-all',
    params: callParams,
    response: z.object({ success: z.literal(true), mutedCount: z.number() }),
  },
  muteParticipant: {
    method: 'POST',
    path: '/:callId/mute-participant',
    params: callParams,
    body: z.object({ participantUserId: z.string().min(1) }),
    response: done,
  },
  /** Any participant starts a recording (one active per call; a second start gets the active one). */
  recordingStart: {
    method: 'POST',
    path: '/:callId/recording/start',
    params: callParams,
    body: z.object({ recordingType: z.enum(RecordingType).optional(), name: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      alreadyActive: z.boolean(),
      recording: z.object({
        id: z.string(),
        name: z.string().nullable(),
        recordingType: z.string(),
        status: z.string(),
        startedBy: z.string().nullable(),
        startedAt: date,
      }),
    }),
  },
  /** Its starter stops the active recording (or `recordingId`), renaming it when `name` is given. */
  recordingStop: {
    method: 'POST',
    path: '/:callId/recording/stop',
    params: callParams,
    body: z.object({ recordingId: z.string().optional(), name: z.string().optional() }),
    response: z.object({ success: z.literal(true), recordingId: z.string() }),
  },
  /** The host turns audio, camera or screen share off (or back on) for everyone else. */
  hostControls: {
    method: 'POST',
    path: '/:callId/host-controls',
    params: callParams,
    // Read by normalizeHostControls: a field left out keeps its current value; lockMic,
    // lockCamera and lockScreenShare are the older names, read when the new one is not given.
    body: z.object({
      turnOffAudio: z.boolean().optional(),
      turnOffCamera: z.boolean().optional(),
      turnOffScreenShare: z.boolean().optional(),
      lockMic: z.boolean().optional(),
      lockCamera: z.boolean().optional(),
      lockScreenShare: z.boolean().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      hostControls: z.object({ turnOffAudio: z.boolean(), turnOffCamera: z.boolean(), turnOffScreenShare: z.boolean() }),
      failedParticipantCount: z.number(),
    }),
  },
  /** End of call, transcription was turned off: the host keeps or discards the transcript. */
  transcriptDisposition: {
    method: 'POST',
    path: '/:callId/transcript-disposition',
    params: callParams,
    body: z.object({ disposition: z.enum(['keep', 'discard']) }),
    response: z.object({ success: z.literal(true), disposition: z.enum(['keep', 'discard']) }),
  },
  /** The host's transcription on/off, into the room metadata for late joiners. */
  transcriptionState: {
    method: 'PATCH',
    path: '/:callId/transcription-state',
    params: callParams,
    body: z.object({ enabled: z.boolean() }),
    response: z.object({ success: z.literal(true), enabled: z.boolean() }),
  },
  /**
   * A participant's control of a voice agent in the call (Xyne Colleague): talk, stop, ask for
   * control, or hand it on (approve). Sent to the agent by the server, which holds no call key, as
   * the browsers' own data messages are end-to-end encrypted and the agent holds none either.
   */
  colleagueControl: {
    method: 'POST',
    path: '/:callId/colleague-control',
    params: callParams,
    body: z.object({
      agent: z.string().min(1).max(200),
      command: z.enum(['talk', 'stop', 'ask', 'approve']),
      /** approve: who gets control (the one who asked). */
      newControllerId: z.string().min(1).max(200).optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
  /** Build the transcript attachment and summary now (the "View Transcript" retry). */
  processTranscript: {
    method: 'POST',
    path: '/:callId/process-transcript',
    params: callParams,
    body: z.object({ messageId: z.string().optional() }),
    response: z.object({ success: z.literal(true), message: z.string().optional(), attachmentId: z.string().optional() }),
  },
  /**
   * The main transcript in a language. `original` answers it at once; any other supported language
   * is translated in the background (202, `pending`) and answered `ready` once it is cached, so
   * the client asks again until then.
   */
  translateTranscript: {
    method: 'POST',
    path: '/:callId/translate-transcript',
    params: callParams,
    body: z.object({ language: z.string().optional() }),
    response: z.object({ success: z.literal(true), status: z.enum(['ready', 'pending']), text: z.string().optional() }),
  },
  /**
   * A call's sealed transcript as an encrypted file download (crypto/sealed-transcript.ts): the
   * agent's container streamed through the encryption service, re-encrypted from the call's
   * transcript key to this session's transit key, as every encrypted file is. The client sends
   * `x-file-encryption: XEF1` and decrypts the answer. Same access as `translateTranscript`. 404
   * when the call has no sealed transcript (an older plaintext one is read through
   * `translateTranscript`); 409 `TRANSIT_KEY_REQUIRED` when the request names no transit key.
   */
  sealedTranscript: {
    method: 'GET',
    path: '/:callId/sealed-transcript',
    params: callParams,
    response: z.never(),
    file: true,
  },
  /** Its starter renames a recording. */
  renameRecording: {
    method: 'POST',
    path: '/:callId/recordings/:recordingId/update',
    params: z.object({ callId: z.string().min(1), recordingId: z.string().min(1) }),
    body: z.object({ name: z.string().optional() }),
    response: z.object({ success: z.literal(true), recording: z.object({ id: z.string(), name: z.string().nullable() }) }),
  },
  /** The call's collaborative notes canvas (one per recurring series), created on first open. */
  notesCanvas: {
    method: 'POST',
    path: '/:callId/notes-canvas',
    params: callParams,
    response: z.object({ success: z.literal(true), canvasId: z.string(), isSeriesCanvas: z.boolean() }),
  },
  /** A participant answers the invite of a future call (or of every instance of its series). */
  rsvp: {
    method: 'POST',
    path: '/:callId/rsvp',
    params: callParams,
    body: z.object({ status: z.enum(MeetingStatus), isSeries: z.boolean().optional() }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      rsvpStatus: z.enum(MeetingStatus),
      seriesUpdated: z.boolean(),
      instanceCount: z.number(),
    }),
  },
  sharing: recordingSharing,
  emailContext: recordingEmailContext,
  sendEmail: recordingSendEmail,
  /** Legacy leave (older app versions): answers success and does nothing; the LiveKit webhook records the leave. */
  leave: { method: 'POST', path: '/:callId/leave', params: callParams, response: done },
  /** The host removes a participant; rejoining needs re-admission. */
  removeParticipant: {
    method: 'POST',
    path: '/:callId/remove-participant',
    params: callParams,
    body: z.object({ participantUserId: z.string().min(1) }),
    response: done,
  },
  /** Whoever admits a lobby guest stores the call key locked to `guestPublicKey` (409 if the guest's key has changed). */
  guestKeyBox: {
    method: 'POST',
    path: '/:callId/guest-key-box',
    params: callParams,
    body: z.object({ participantId: z.string().min(1), guestPublicKey: p256PublicKey, keyBox: guestCallKeyBox }),
    response: done,
  },
});
