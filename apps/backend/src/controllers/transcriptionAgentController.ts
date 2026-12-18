import { Request, Response } from 'express';
import { CallStatus, CallType } from '@xyne/shared';
import { z } from 'zod';
import { DatabaseClient } from '@/database/client';
import type { DbCall } from '@/database/db';
import { repositories } from '@/database/repositories';
import { answerTranscriptionAgentInCallWorkspace, type TranscriptionAgentRequest } from '@/bypassAcl/workspace/transcriptionAgent';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { computeSttHintNames, STT_HINT_NAMES_REDIS_KEY } from '@/queues/warmUserRegistryQueue';
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { callEncryptionService } from '@/services/callEncryptionService';
import { findCallInItsWorkspace, pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { config } from '@/config/env';
import { getEncryptionProvider, type CallStorageKey } from '@/services/encryption';
import { livekitService } from '@/services/liveKitService';
import { issueCallSttTickets, sttGatewayConfigured, type CallSttChoice } from '@/services/sttTicketService';
// import { CallController } from './callController';

/**
 * Controller for transcription agent webhooks and tool calls
 * Handles S2S (service-to-service) authenticated requests from Python transcription agent.
 * The routes are typed (api/internal-api/transcription-agent); `getVoiceprints` and
 * `getUserNames` are disabled (not call-scoped, so the shared agent key could read every
 * tenant's data) and not mounted.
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
  /** Version of the agent's transit key pinned in the encryption service; absent when it has none. */
  transitKeyVersion: z.number().int().min(1).optional(),
});

/**
 * A route's answer: the status and the JSON body (200 is the success). The typed controllers
 * (api/internal-api/transcription-agent) send it.
 */
export type AgentAnswer = { status: number; body: Record<string, unknown> };

/** The query string as Express parsed it (strings, arrays or objects). */
type AgentQuery = Record<string, unknown>;

/** A caller-supplied `limit` query param, parsed and bounded so one request can't pull a whole table. */
const clampLimit = (value: unknown, fallback: number, max: number): number => {
  const parsed = typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

class TranscriptionAgentController {
  // private callController: CallController;

  constructor() {
    // this.callController = new CallController();
  }

  /**
   * The agent's key is shared across tenants, so answer `request` in the workspace of the call
   * named in the URL.
   */
  inCallWorkspace = async (callId: string, request: TranscriptionAgentRequest): Promise<AgentAnswer> => {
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
   * Webhook called by Python transcription agent when transcript file is uploaded to GCS.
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
   * The agent calls this after LiveKit hands it a job and before it joins the room: it
   * joins an encrypted call only with the key from here, never anything LiveKit carried.
   * A service-issued key comes back encrypted by the encryption service to the agent's pinned
   * key (`encryptedKey`); a derived one is sealed to the job's one-time X25519 key (`sealedKey`).
   * Only a dispatch this backend created (recorded in Redis at dispatch time) gets a
   * session, bound to the first public key that claims it: a stolen agent API key can't
   * fetch keys on its own, and LiveKit can't invent a dispatch. Retries with the same key
   * get the same answer, which is useless to anyone without the job's private key.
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

      const { dispatchId, publicKey, transitKeyVersion } = parsed.data;
      const claim = await redisService.claimAgentDispatch(dispatchId, callId, publicKey, AGENT_DISPATCH_CLAIM_TTL_SECONDS);
      if (claim !== 'claimed_by_caller') {
        // `unknown` (not recorded for this call) may just mean the record hasn't landed yet,
        // so the agent retries it briefly; `claimed` by another key is final.
        logger.warn(`[${callId}] agent_call_session_refused | reason=dispatch_${claim}, dispatch_id=${dispatchId}`);
        return { status: 403, body: { success: false, error: 'Dispatch not recognised', reason: `dispatch_${claim}` } };
      }

      // The role this backend recorded at dispatch decides, never the caller. xyne-transcriber's
      // (media) get no key of their own, whatever the call; Xyne Colleague's (voice-agent) get the
      // call key on its own pinned key.
      const role = await redisService.agentDispatchRole(dispatchId);
      if (role === 'media') {
        return await this.mediaSessionAnswer(call, dispatchId);
      }
      const isVoiceAgent = role === 'voice-agent';

      // Sealed transcripts: the call's transcript key, as a grant only the agent's pinned key
      // opens. Without it the agent would store plaintext, so a session that should carry one
      // and can't is refused (409: misconfigured, final) or retried (503: service unavailable).
      // Xyne Colleague stores no transcript, and the grant is for the transcription agent's key
      // (role transcription), which the colleague's own key could not open: it gets none.
      let transcriptKey: CallStorageKey | undefined;
      if (config.internal.transcriptSealingEnabled && !isVoiceAgent) {
        if (!transitKeyVersion) {
          logger.error(`[${callId}] agent_call_session_refused | reason=no_agent_transit_key, transcript_sealing=true`);
          return { status: 409, body: { success: false, error: 'Transcript sealing needs the agent transit key', reason: 'transcript_key_unavailable' } };
        }
        try {
          transcriptKey = await getEncryptionProvider().sealCallStorageKey({
            workspaceId: call.workspaceId,
            callId,
            proxyClient: { role: 'transcription', version: transitKeyVersion },
          });
        } catch (error) {
          logger.error(`[${callId}] agent_call_session_failed | reason=transcript_key, dispatch_id=${dispatchId}`, error);
          return { status: 503, body: { success: false, error: 'Transcript key unavailable' } };
        }
      }
      // `wrappedKey` is storage (DEK) ciphertext; the typed answer step refuses that to a caller with
      // no transit key (framework/answerEncryption.ts). The agent only stores it beside the object
      // (the encryption service alone unwraps it), so it travels base64-encoded, as opaque bytes.
      const sealing = transcriptKey
        ? {
            transcriptKey: {
              wrappedKeyBase64: Buffer.from(transcriptKey.wrappedKey, 'utf8').toString('base64'),
              grant: transcriptKey.grant,
              keyVersion: transcriptKey.keyVersion,
            },
          }
        : {};
      logger.info(`[${callId}] e2ee: backend_agent_key_relayed`, {
        transcriptSealing: transcriptKey ? 'on' : 'off',
        keyVersion: transcriptKey?.keyVersion,
        // The backend only relays: the grant opens with the agent's own key, never here.
        backendHoldsKey: false,
      });

      // STT tickets for the providers this call runs (the room metadata's STT choice): the agent
      // has no STT key, it sends these to the STT gateway instead. Xyne Colleague runs no STT here.
      const stt = isVoiceAgent ? {} : await this.callSttTickets(callId);

      const encryption = isVoiceAgent
        ? await callEncryptionService.credentialsForVoiceAgent(call, pinCallEncryptionKeyVersion, transitKeyVersion)
        : await callEncryptionService.credentialsForAgent(call, pinCallEncryptionKeyVersion, transitKeyVersion);
      if (!encryption) {
        logger.info(`[${callId}] agent_call_session_issued | encrypted=false, transcript_sealed=${!!transcriptKey}, dispatch_id=${dispatchId}`);
        return { status: 200, body: { success: true, encrypted: false, ...sealing, ...stt } };
      }

      if (encryption.encryptedKey) {
        logger.info(`[${callId}] agent_call_session_issued | encrypted=true, source=service, transcript_sealed=${!!transcriptKey}, dispatch_id=${dispatchId}`);
        return { status: 200, body: { success: true, encrypted: true, encryptedKey: encryption.encryptedKey, ...sealing, ...stt } };
      }
      const sealedKey = callEncryptionService.sealKeyForAgent(callId, encryption.key, publicKey);
      logger.info(`[${callId}] agent_call_session_issued | encrypted=true, transcript_sealed=${!!transcriptKey}, dispatch_id=${dispatchId}`);
      return { status: 200, body: { success: true, encrypted: true, sealedKey, ...sealing, ...stt } };
    } catch (error) {
      logger.error(`[${callId}] agent_call_session_failed`, error);
      return { status: 500, body: { success: false, error: 'Failed to open call session' } };
    }
  };

  /** The session of a call the split pipeline transcribes: relayed, and opened by neither side of it. */
  private async mediaSessionAnswer(call: DbCall, dispatchId: string): Promise<AgentAnswer> {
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
      return { status: 200, body: { success: true, encrypted: true, ...session } };
    } catch (error) {
      logger.error(`[${callId}] agent_call_session_failed | reason=transcription_session, dispatch_id=${dispatchId}`, error);
      return { status: 503, body: { success: false, error: 'Transcription session unavailable' } };
    }
  }

  /**
   * `{ stt: { tickets } }` for the /session answer: one STT ticket per provider the call runs, as
   * its room metadata says (callSttRouting.ts). Empty when the STT gateway isn't configured; a
   * failure here never fails the session (the agent joins and logs that it has no STT).
   */
  private async callSttTickets(callId: string): Promise<{ stt?: { tickets: Record<string, string> } }> {
    if (!sttGatewayConfigured()) return {};
    try {
      const room = await livekitService.getRoomInfo(callId);
      let choice: CallSttChoice = {};
      try {
        choice = room?.metadata ? (JSON.parse(room.metadata) as CallSttChoice) : {};
      } catch {
        choice = {};
      }
      const tickets = await issueCallSttTickets(callId, choice);
      logger.info(`[${callId}] stt_tickets_issued | providers=${Object.keys(tickets).sort().join(',') || 'none'}`);
      return { stt: { tickets } };
    } catch (error) {
      logger.error(`[${callId}] stt_tickets_failed`, error);
      return {};
    }
  }

  /**
   * GET /internal/transcription-agent/:callId/my-tickets
   * Get tickets assigned to a specific user (by userId)
   * Query params: userId, status (optional), limit (optional, default 10)
   */
  myTicketsAnswer = async (callId: string, query: AgentQuery): Promise<AgentAnswer> => {
    const { userId, status, limit = '10' } = query;

    try {
      if (!callId) {
        return { status: 400, body: { success: false, error: 'callId is required' } };
      }

      if (!userId || typeof userId !== 'string') {
        return { status: 400, body: { success: false, error: 'userId is required' } };
      }

      logger.info(`[GetMyTickets] Fetching tickets for user ${userId} in call ${callId}`);

      const db = DatabaseClient.getInstance();

      // Get call to verify it exists and get project context
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.error(`[GetMyTickets] Call not found: ${callId}`);
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }

      // The agent's key is shared, so only answer for someone who is actually in this call.
      const isInCall = userId === call.createdByUserId || (await repositories.calls.findParticipant(call.id, userId)) !== null;
      if (!isInCall) {
        logger.warn(`[GetMyTickets] Refused: user ${userId} is not a participant of call ${callId}`);
        return { status: 403, body: { success: false, error: 'User is not a participant of this call' } };
      }

      // Build query filters
      const whereClause: any = {
        assignedTo: userId,
      };

      // Optionally filter by statusV2
      if (status && typeof status === 'string') {
        whereClause.statusV2 = status.toUpperCase();
      }

      // Fetch tickets assigned to user
      const tickets = await db.ticket.findMany({
        where: whereClause,
        orderBy: { createdAt: 'desc' },
        take: clampLimit(limit, 10, 50),
        select: {
          id: true,
          xyneId: true,
          title: true,
          description: true,
          status: true,
          priority: true,
          stageName: true,
          createdAt: true,
          eta: true,
        },
      });

      logger.info(`[GetMyTickets] Found ${tickets.length} tickets for user ${userId}`);

      return {
        status: 200,
        body: {
          success: true,
          tickets,
          count: tickets.length,
        },
      };
    } catch (error) {
      logger.error(`[GetMyTickets] Failed to get tickets for call ${callId}:`, error);
      return { status: 500, body: { success: false, error: 'Failed to get tickets' } };
    }
  };

  /**
   * GET /internal/transcription-agent/:callId/search-users
   * Search users by name for AI assistant invite feature
   * Query params: q (search query), limit (optional, default 5), excludeUserIds (optional array of user IDs to exclude)
   */
  searchUsersAnswer = async (callId: string, query: AgentQuery): Promise<AgentAnswer> => {
    const { q, limit = '5', excludeUserIds } = query;

    try {
      if (!callId) {
        return { status: 400, body: { success: false, error: 'callId is required' } };
      }

      if (!q || typeof q !== 'string' || q.trim().length < 2) {
        return { status: 400, body: { success: false, error: 'Search query (q) of at least 2 characters is required' } };
      }

      logger.info(`[SearchUsers] Searching users with query "${q}" for call ${callId}`);

      const db = DatabaseClient.getInstance();

      const excludedIds = Array.isArray(excludeUserIds)
        ? excludeUserIds
        : typeof excludeUserIds === 'string'
          ? excludeUserIds.split(',')
          : [];

      const whereClause: any = {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
        ],
        status: 'ACTIVE',
        ...(excludedIds.length > 0 ? { id: { notIn: excludedIds } } : {}),
      };

      // Search users by name (case-insensitive)
      const users = await db.user.findMany({
        where: whereClause,
        take: clampLimit(limit, 5, 20),
        select: {
          id: true,
          name: true,
          email: true,
        },
      });

      logger.info(`[SearchUsers] Found ${users.length} users matching "${q}"${excludedIds.length > 0 ? ` (excluding ${excludedIds.length} users)` : ''}`);

      return {
        status: 200,
        body: {
          success: true,
          users,
          count: users.length,
        },
      };
    } catch (error) {
      logger.error(`[SearchUsers] Failed to search users for call ${callId}:`, error);
      return { status: 500, body: { success: false, error: 'Failed to search users' } };
    }
  };

  /**
   * GET /internal/transcription-agent/voiceprints
   * Returns all enrolled voice signatures for real-time speaker identification.
   * Called by the Python agent at runtime instead of reading from room metadata,
   * so there is no 64 KB LiveKit metadata limit and the list stays up-to-date.
   */
  getUserNames = async (_req: Request, res: Response): Promise<void> => {
    try {
      // STT hint priority (highest first): static hot words (added client-side by the
      // agent) > bot users > active human users on our own domain. The ordered,
      // deduplicated list is precomputed daily by warmUserRegistryQueue and cached in
      // Redis; fall back to computing it live if the cache hasn't been populated yet
      // (fresh deploy / Redis flush) so the endpoint never just returns nothing.
      const cached = await redisService.get(STT_HINT_NAMES_REDIS_KEY);
      let names: string[];
      if (cached) {
        names = JSON.parse(cached) as string[];
      } else {
        logger.warn('[UserNames] Cache miss — computing live (warm-user-registry cron may not have run yet)');
        names = await computeSttHintNames();
      }

      logger.info(`[UserNames] Returning ${names.length} user display names to agent`);
      res.json({ success: true, names });
    } catch (error) {
      logger.error('[UserNames] Failed to fetch user names:', error);
      res.status(500).json({ success: false, error: 'Failed to fetch user names' });
    }
  };

  getVoiceprints = async (_req: Request, res: Response): Promise<void> => {
    try {
      const db = DatabaseClient.getInstance();

      const profiles = await db.userProfile.findMany({
        where: { voiceSignature: { not: null } },
        select: { userId: true, voiceSignature: true },
      });

      const userIds = profiles.map((p) => p.userId);
      const users = await db.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      });

      const userMap = new Map(users.map((u) => [u.id, u]));

      const voiceprints = profiles
        .filter((p) => p.voiceSignature)
        .map((p) => {
          const user = userMap.get(p.userId);
          return {
            userId: p.userId,
            name: user?.name || user?.email || 'Unknown',
            embeddingB64: (p.voiceSignature as Buffer).toString('base64'),
          };
        });

      logger.info(`[Voiceprints] Returning ${voiceprints.length} voiceprints to agent`);
      res.json({ success: true, voiceprints });
    } catch (error) {
      logger.error('[Voiceprints] Failed to fetch voiceprints:', error);
      res.status(500).json({ success: false, error: 'Failed to fetch voiceprints' });
    }
  };
}

export const transcriptionAgentController = new TranscriptionAgentController();
