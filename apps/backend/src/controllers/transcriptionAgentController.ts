import { Request, Response } from 'express';
import { CallStatus, CallType } from '@xyne/shared';
import { z } from 'zod';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { runWithContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
import { transcriptObjectPath, transcriptService } from '@/services/transcriptService';
import { redisService } from '@/services/redisService';
import { computeSttHintNames, STT_HINT_NAMES_REDIS_KEY } from '@/queues/warmUserRegistryQueue';
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { AgentTranscriptKeyRequiredError, callEncryptionService } from '@/services/callEncryptionService';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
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
  /** The agent can seal the transcript it stores (its image has the private crypto module). */
  transcriptEncryption: z.boolean().optional(),
});

/**
 * Where the agent stored a transcript (python-agent TranscriptionStorage.ready_payload). Only
 * the path: entries, times and whether it is sealed are read from the object's own metadata.
 * `encrypted` is compared with that metadata for a log line only.
 */
const transcriptObjectSchema = z.object({
  path: z.string().min(1).max(512),
  encrypted: z.boolean(),
});
const transcriptReadySchema = z.object({
  hasTranscript: z.boolean().optional(),
  transcript: transcriptObjectSchema.optional(),
  identifiedTranscript: transcriptObjectSchema.optional(),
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
   * The agent's key is shared across tenants, so scope every query in `handler` to the
   * workspace of the call named in the URL.
   */
  inCallWorkspace = async (callId: string, handler: () => Promise<AgentAnswer>): Promise<AgentAnswer> => {
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }
      return await runWithContext({ userId: call.createdByUserId, workspaceId: call.workspaceId }, handler);
    } catch (error) {
      logger.error(`[TranscriptionAgent] Failed to resolve call ${callId}:`, error);
      return { status: 500, body: { success: false, error: 'Internal error' } };
    }
  };

  /**
   * POST /internal/transcription-agent/:callId/transcript-ready
   * The agent calls this when the call ends, after its final flush. It sends only where the
   * transcript is (the agent stored it formatted, and sealed when the call has a storage key);
   * the backend checks the path is this call's and answers once the processing (record the
   * transcript, then the summary) is queued: a slow summary never makes the agent retry, and a
   * backend restart mid-processing retries the job instead of losing it.
   */
  transcriptReadyAnswer = async (callId: string, body: unknown): Promise<AgentAnswer> => {
    if (!callId) {
      return { status: 400, body: { success: false, error: 'Call ID is required' } };
    }

    const parsed = transcriptReadySchema.safeParse(body);
    if (!parsed.success) {
      return { status: 400, body: { success: false, error: 'Invalid transcript-ready body' } };
    }
    const { hasTranscript, transcript, identifiedTranscript } = parsed.data;
    if (
      (transcript && transcript.path !== transcriptObjectPath(callId)) ||
      (identifiedTranscript && identifiedTranscript.path !== transcriptObjectPath(callId, true))
    ) {
      logger.warn(`[${callId}] transcript_ready_refused | reason=path_mismatch`);
      return { status: 400, body: { success: false, error: 'Transcript path is not this call\'s' } };
    }

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        return { status: 404, body: { success: false, error: 'Call not found' } };
      }
      if (call.callType !== CallType.HEADLESS && !(await repositories.messages.findHeadMessageByCallId(callId))) {
        logger.error(`[${callId}] transcript_ready_refused | reason=no_call_message`);
        return { status: 404, body: { success: false, error: 'Call message not found' } };
      }

      // The stored object, not the request, says what it holds (entries, sealed or not).
      const report = transcript || hasTranscript !== false ? await transcriptService.storedTranscriptReport(callId) : null;
      if ((transcript || hasTranscript) && !report) {
        logger.warn(`[${callId}] transcript_ready_without_object | path=${transcriptObjectPath(callId)}`);
      }
      if (report && transcript && report.transcript.encrypted !== transcript.encrypted) {
        logger.warn(`[${callId}] transcript_ready_encryption_mismatch | reported=${transcript.encrypted}, stored=${report.transcript.encrypted}`);
      }
      // Success only once the job is in Redis; if it cannot be queued the agent gets a 500 and retries.
      const queued = await transcriptReadyQueue.enqueue(callId, report?.transcript.entryCount ?? 0);
      logger.info(
        `[${callId}] transcript_ready_accepted | has_transcript=${report !== null}, entries=${report?.transcript.entryCount ?? 0}, ` +
          `encrypted=${report?.transcript.encrypted ?? false}, identified=${report?.identified !== undefined}, queued=${queued}`,
      );
      return { status: 200, body: { success: true, message: queued ? 'Transcript queued' : 'Transcript already queued' } };
    } catch (error) {
      logger.error(`[${callId}] transcript_ready_failed`, error);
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

      const { dispatchId, publicKey, transitKeyVersion, transcriptEncryption } = parsed.data;
      const claim = await redisService.claimAgentDispatch(dispatchId, callId, publicKey, AGENT_DISPATCH_CLAIM_TTL_SECONDS);
      if (claim !== 'claimed_by_caller') {
        // `unknown` (not recorded for this call) may just mean the record hasn't landed yet,
        // so the agent retries it briefly; `claimed` by another key is final.
        logger.warn(`[${callId}] agent_call_session_refused | reason=dispatch_${claim}, dispatch_id=${dispatchId}`);
        return { status: 403, body: { success: false, error: 'Dispatch not recognised', reason: `dispatch_${claim}` } };
      }

      const [encryption, storageKey] = await Promise.all([
        callEncryptionService.credentialsForAgent(call, pinCallEncryptionKeyVersion, transitKeyVersion),
        callEncryptionService.transcriptStorageKeyForAgent(call, transcriptEncryption ? transitKeyVersion : undefined),
      ]);
      // The agent encrypts the transcript it writes with this key; absent, it writes plaintext.
      const transcript = storageKey ? { storageKey } : {};
      const logTranscript = `transcript_encrypted=${storageKey !== undefined}`;
      if (!encryption) {
        logger.info(`[${callId}] agent_call_session_issued | encrypted=false, ${logTranscript}, dispatch_id=${dispatchId}`);
        return { status: 200, body: { success: true, encrypted: false, ...transcript } };
      }

      if (encryption.encryptedKey) {
        logger.info(`[${callId}] agent_call_session_issued | encrypted=true, source=service, ${logTranscript}, dispatch_id=${dispatchId}`);
        return { status: 200, body: { success: true, encrypted: true, encryptedKey: encryption.encryptedKey, ...transcript } };
      }
      const sealedKey = callEncryptionService.sealKeyForAgent(callId, encryption.key, publicKey);
      logger.info(`[${callId}] agent_call_session_issued | encrypted=true, ${logTranscript}, dispatch_id=${dispatchId}`);
      return { status: 200, body: { success: true, encrypted: true, sealedKey, ...transcript } };
    } catch (error) {
      if (error instanceof AgentTranscriptKeyRequiredError) {
        // Final: an agent that can't seal the transcript must not join, and retrying can't change it.
        logger.warn(`[${callId}] agent_call_session_refused | reason=transcript_key_required`);
        return { status: 403, body: { success: false, error: 'This agent cannot encrypt the transcript', reason: 'transcript_key_required' } };
      }
      logger.error(`[${callId}] agent_call_session_failed`, error);
      return { status: 500, body: { success: false, error: 'Failed to open call session' } };
    }
  };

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
