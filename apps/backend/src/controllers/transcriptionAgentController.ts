import { CallStatus, CallType, isVoiceAgentIdentity } from '@xyne/shared';
import { z } from 'zod';
import type { DbCall } from '@/database/db';
import { repositories } from '@/database/repositories';
import { answerTranscriptionAgentInCallWorkspace, type TranscriptionAgentRequest } from '@/bypassAcl/workspace/transcriptionAgent';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { isAgentSessionFor, signAgentSession } from '@/services/agentSessionToken';
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { callEncryptionService } from '@/services/callEncryptionService';
import { findCallInItsWorkspace, pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { colleagueVoicePrompt } from '@/services/xyneColleagueVoice';
// import { CallController } from './callController';

/**
 * Answers the call agent (apps/call-agent-backend): its session for a call, and its report that
 * the transcript is ready. The routes are typed (api/internal-api/transcription-agent).
 */
/** A dispatched agent may still be joining before the webhook flips the call ACTIVE. */
const SESSION_CALL_STATUSES = new Set<CallStatus>([
  CallStatus.PENDING,
  CallStatus.SCHEDULED,
  CallStatus.ACTIVE,
  CallStatus.IN_PROGRESS,
]);

/** How long a dispatch stays bound to the agent key that claimed it. */
const AGENT_DISPATCH_CLAIM_TTL_SECONDS = 60 * 60;

/** Raw 32-byte X25519 public key, base64. */
const callSessionBodySchema = z.object({
  publicKey: z.string().refine((value) => callEncryptionService.isUsableAgentPublicKey(value), 'publicKey must be a 32-byte X25519 key'),
  /** The LiveKit dispatch this job belongs to (`ctx.job.dispatch_id`). */
  dispatchId: z.string().min(1).max(128),
  /** The keyless Xyne Colleague's LiveKit identity (`agent-voice-…`): the call's control messages name it. */
  identity: z.string().min(1).max(256).optional(),
});

/**
 * A route's answer: the status and the JSON body (200 is the success). The typed controllers
 * (api/internal-api/transcription-agent) send it.
 */
export type AgentAnswer = { status: number; body: Record<string, unknown> };

class TranscriptionAgentController {
  // private callController: CallController;

  constructor() {
    // this.callController = new CallController();
  }

  /**
   * The agent's key is shared across tenants, so answer `request` in the workspace of the call
   * named in the URL. All but `session` need the token it gave (`agentSession`), which shows the
   * caller was dispatched to this very call.
   */
  inCallWorkspace = async (callId: string, request: TranscriptionAgentRequest, agentSession?: unknown): Promise<AgentAnswer> => {
    if (request.kind !== 'session' && !isAgentSessionFor(agentSession, callId)) {
      logger.warn(`[${callId}] agent_request_refused | reason=no_session_for_call, request=${request.kind}`);
      return { status: 403, body: { success: false, error: "Not this call's agent" } };
    }
    try {
      const call = await findCallInItsWorkspace(callId, 'transcription-agent', 'transcription agent: read the call its URL names, in its workspace');
      if (!call) {
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }
      return await answerTranscriptionAgentInCallWorkspace(call, request);
    } catch (error) {
      logger.error(`[TranscriptionAgent] Failed to resolve call ${callId}:`, error);
      return { status: 500, body: { success: false, error: 'Internal error' } };
    }
  };

  /**
   * POST /internal/transcription-agent/:callId/transcript-ready
   * Called by the call agent once the transcript is stored.
   * Answers once the processing (summary, or the note-taker pipeline) is queued: a slow summary
   * never makes the agent retry, and a backend restart mid-run retries the job instead of
   * losing it. A sealed transcript is queued once per stored entry count.
   */
  transcriptReadyAnswer = async (callId: string, body: unknown): Promise<AgentAnswer> => {
    if (!callId) {
      return { status: 400, body: { success: false, error: 'Call ID is required' } };
    }

    logger.info(`[TranscriptReady] Webhook received for call ${callId}`);

    try {
      // Get call details to find messageId
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.error(`[TranscriptReady] Call not found: ${callId}`);
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }

      // Validate request body
      const transcriptReadySchema = z.object({
        hasTranscript: z.boolean().optional(),
        // A sealed transcript: where it is and its counts. Processing reads the object's own header.
        sealed: z
          .object({ path: z.string(), stats: z.object({ entryCount: z.number() }).passthrough().optional() })
          .passthrough()
          .optional(),
        // This session's transcript could not be stored without overwriting what is there
        // (base_unreadable, base_load_failed, write_conflict).
        notStored: z.object({ reason: z.string().regex(/^[a-z_]{1,64}$/) }).optional(),
      });

      const validationResult = transcriptReadySchema.safeParse(body);
      if (!validationResult.success) {
        logger.error(`[TranscriptReady] Invalid request body:`, validationResult.error);
        return { status: 400, body: { success: false, error: 'hasTranscript must be a boolean if provided' } };
      }

      const { hasTranscript, sealed, notStored } = validationResult.data;
      if (notStored) {
        // Logged (alertable), not kept on the call: nothing reads it there.
        logger.error(`[${call.externalId}] transcript_not_stored | reason=${notStored.reason}`);
      }
      logger.info(`[TranscriptReady] hasTranscript=${hasTranscript} sealed=${!!sealed} entries=${sealed?.stats?.entryCount ?? 'n/a'} for call ${callId}`);
      logger.info(`[${callId}] e2ee: backend_transcript_ready`, {
        transcript: sealed ? 'sealed' : hasTranscript ? 'PLAINTEXT' : 'none',
        entries: sealed?.stats?.entryCount,
      });

      // NOTE_TAKER (HEADLESS / "Xyne Oats") calls never have a channel or message; any other
      // call needs its system message, checked now so the agent hears about a missing one.
      if (call.callType !== CallType.HEADLESS && !(await repositories.messages.findHeadMessageByCallId(callId))) {
        logger.error(`[TranscriptReady] Call message not found for call: ${callId}`);
        return { status: 404, body: { success: false, error: 'Call message not found' } };
      }

      // Success only once the job is in Redis; if it can't be queued the agent gets a 500 and retries.
      const queued = await transcriptReadyQueue.enqueue(
        { callId, hasTranscript: hasTranscript ?? true },
        sealed?.stats?.entryCount,
      );
      return { status: 200, body: { success: true, message: queued ? 'Transcript queued' : 'Transcript already queued' } };
    } catch (error) {
      logger.error(`[TranscriptReady] Failed to accept transcript for call ${callId}:`, error);
      return { status: 500, body: { success: false, error: 'Failed to accept transcript' } };
    }
  };

  /**
   * POST /internal/transcription-agent/:callId/session
   * The agent calls this after LiveKit hands it a job and before it joins the room. It carries what
   * the split pipeline's other services open, and gets no key of its own, whatever the call.
   * Only a dispatch this backend created (recorded in Redis at dispatch time) gets a
   * session, bound to the first public key that claims it: a stolen agent API key can't open a
   * call on its own, and LiveKit can't invent a dispatch. Retries with the same key get the same
   * answer. `sessionToken` is what the agent's later requests for this call must carry.
   * The caller sends every answer with `Cache-Control: no-store`.
   */
  callSessionAnswer = async (callId: string, body: unknown): Promise<AgentAnswer> => {
    const parsed = callSessionBodySchema.safeParse(body);
    if (!callId || !parsed.success) {
      return { status: 400, body: { success: false, error: 'callId, publicKey and dispatchId are required' } };
    }

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }
      if (!SESSION_CALL_STATUSES.has(call.status as CallStatus)) {
        logger.warn(`[${callId}] agent_call_session_refused | reason=call_status, status=${call.status}`);
        return { status: 409, body: { success: false, error: 'Call is not running' } };
      }

      const { dispatchId, publicKey } = parsed.data;
      const claim = await redisService.claimAgentDispatch(dispatchId, callId, publicKey, AGENT_DISPATCH_CLAIM_TTL_SECONDS);
      if (claim !== 'claimed_by_caller') {
        // `unknown` (not recorded for this call) may just mean the record hasn't landed yet,
        // so the agent retries it briefly; `claimed` by another key is final.
        logger.warn(`[${callId}] agent_call_session_refused | reason=dispatch_${claim}, dispatch_id=${dispatchId}`);
        return { status: 403, body: { success: false, error: 'Dispatch not recognised', reason: `dispatch_${claim}` } };
      }

      // The kind recorded at dispatch decides, never the caller.
      if ((await redisService.agentDispatchRole(dispatchId)) === 'colleague') {
        return await this.colleagueSessionAnswer(call, dispatchId, parsed.data.identity);
      }
      return await this.sessionAnswer(call, dispatchId);
    } catch (error) {
      logger.error(`[${callId}] agent_call_session_failed`, error);
      return { status: 500, body: { success: false, error: 'Failed to open call session' } };
    }
  };

  /** The session of a call the split pipeline transcribes: relayed, and opened by neither side of it. */
  private async sessionAnswer(call: DbCall, dispatchId: string): Promise<AgentAnswer> {
    const callId = call.externalId;
    const supported = config.internal.transcriptSealingEnabled && (await callEncryptionService.isServiceKeyedForJoin(call, pinCallEncryptionKeyVersion));
    if (!supported) {
      logger.error(`[${callId}] agent_call_session_refused | reason=not_service_keyed_and_sealed, dispatch_id=${dispatchId}`);
      return { status: 409, body: { success: false, error: 'This call cannot be transcribed by the split pipeline', reason: 'not_service_keyed' } };
    }
    try {
      const session = await getEncryptionProvider().openTranscriptionSession({
        workspaceId: call.workspaceId,
        callId,
        proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      });
      logger.info(`[${callId}] agent_call_session_issued | recipient=media, dispatch_id=${dispatchId}`);
      return { status: 200, body: { success: true, encrypted: true, sessionToken: signAgentSession({ callId, dispatchId }), ...session } };
    } catch (error) {
      logger.error(`[${callId}] agent_call_session_failed | reason=transcription_session, dispatch_id=${dispatchId}`, error);
      return { status: 503, body: { success: false, error: 'Transcription session unavailable' } };
    }
  }

  /**
   * The keyless Xyne Colleague's session: relayed, and opened by neither side of it. Its grant
   * lasts 4 hours; a colleague still in a call then leaves, and is dispatched again like any call
   * agent that left (livekitWebhookController), with a session of its own.
   */
  private async colleagueSessionAnswer(call: DbCall, dispatchId: string, identity: string | undefined): Promise<AgentAnswer> {
    const callId = call.externalId;
    if (!identity || !isVoiceAgentIdentity(identity)) {
      return { status: 400, body: { success: false, error: 'identity must be the colleague\'s LiveKit identity' } };
    }
    if (!(await callEncryptionService.isServiceKeyedForJoin(call, pinCallEncryptionKeyVersion))) {
      logger.error(`[${callId}] agent_call_session_refused | reason=not_service_keyed, role=colleague, dispatch_id=${dispatchId}`);
      return { status: 409, body: { success: false, error: 'The keyless colleague needs a call keyed by the encryption service', reason: 'not_service_keyed' } };
    }
    try {
      const session = await getEncryptionProvider().openColleagueSession({
        workspaceId: call.workspaceId,
        callId,
        identity,
        prompt: await colleagueVoicePrompt(),
        proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      });
      logger.info(`[${callId}] agent_call_session_issued | recipient=colleague, dispatch_id=${dispatchId}`);
      return { status: 200, body: { success: true, encrypted: true, sessionToken: signAgentSession({ callId, dispatchId }), ...session } };
    } catch (error) {
      logger.error(`[${callId}] agent_call_session_failed | reason=colleague_session, dispatch_id=${dispatchId}`, error);
      return { status: 503, body: { success: false, error: 'Colleague session unavailable' } };
    }
  }
}

export const transcriptionAgentController = new TranscriptionAgentController();
