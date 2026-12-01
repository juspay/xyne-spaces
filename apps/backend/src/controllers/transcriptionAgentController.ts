import { Request, Response } from 'express';
import { CallStatus, CallType } from '@xyne/shared';
import { z } from 'zod';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { runWithContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
import { transcriptObjectPath, transcriptService } from '@/services/transcriptService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { redisService } from '@/services/redisService';
import { computeSttHintNames, STT_HINT_NAMES_REDIS_KEY } from '@/queues/warmUserRegistryQueue';
import { AgentTranscriptKeyRequiredError, callEncryptionService } from '@/services/callEncryptionService';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
// import { CallController } from './callController';

/**
 * Controller for transcription agent webhooks and tool calls
 * Handles S2S (service-to-service) authenticated requests from Python transcription agent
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

/** What the agent stored (python-agent TranscriptionStorage.ready_payload). */
const transcriptObjectSchema = z.object({
  path: z.string().min(1).max(512),
  entryCount: z.number().int().min(0),
  encrypted: z.boolean(),
  durationSeconds: z.number().min(0).optional(),
  participantCount: z.number().int().min(0).optional(),
});
const transcriptReadySchema = z.object({
  hasTranscript: z.boolean().optional(),
  transcript: transcriptObjectSchema.optional(),
  identifiedTranscript: transcriptObjectSchema.optional(),
});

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
  inCallWorkspace =
    (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        const call = await repositories.calls.findByExternalId(req.params.callId);
        if (!call) {
          res.status(404).json({ success: false, error: 'Call not found' });
          return;
        }
        await runWithContext({ userId: call.createdByUserId, workspaceId: call.workspaceId }, () => handler(req, res));
      } catch (error) {
        logger.error(`[TranscriptionAgent] Failed to resolve call ${req.params.callId}:`, error);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'Internal error' });
      }
    };

  /**
   * POST /internal/transcription-agent/:callId/transcript-ready
   * The agent calls this when the call ends, after its final flush. It sends only where the
   * transcript is (the agent stored it formatted, and sealed when the call has a storage key);
   * the backend checks the path is this call's, takes the facts from the object's own metadata,
   * records it and answers 202 before the summary runs, so a slow summary never makes the agent
   * retry and process the call twice.
   */
  transcriptReady = async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    if (!callId) {
      res.status(400).json({ success: false, error: 'Call ID is required' });
      return;
    }

    const parsed = transcriptReadySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid transcript-ready body' });
      return;
    }
    const { hasTranscript, transcript, identifiedTranscript } = parsed.data;
    if (
      (transcript && transcript.path !== transcriptObjectPath(callId)) ||
      (identifiedTranscript && identifiedTranscript.path !== transcriptObjectPath(callId, true))
    ) {
      logger.warn(`[${callId}] transcript_ready_refused | reason=path_mismatch`);
      res.status(400).json({ success: false, error: 'Transcript path is not this call\'s' });
      return;
    }

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }
      const callMessage =
        call.callType === CallType.HEADLESS ? null : await repositories.messages.findHeadMessageByCallId(callId);
      if (call.callType !== CallType.HEADLESS && !callMessage) {
        logger.error(`[${callId}] transcript_ready_refused | reason=no_call_message`);
        res.status(404).json({ success: false, error: 'Call message not found' });
        return;
      }

      // The stored object, not the request, says what it holds (entries, sealed or not).
      const report = transcript || hasTranscript !== false ? await transcriptService.storedTranscriptReport(callId) : null;
      if ((transcript || hasTranscript) && !report) {
        logger.warn(`[${callId}] transcript_ready_without_object | path=${transcriptObjectPath(callId)}`);
      }
      if (report && transcript && report.transcript.encrypted !== transcript.encrypted) {
        logger.warn(`[${callId}] transcript_ready_encryption_mismatch | reported=${transcript.encrypted}, stored=${report.transcript.encrypted}`);
      }
      logger.info(
        `[${callId}] transcript_ready_accepted | has_transcript=${report !== null}, entries=${report?.transcript.entryCount ?? 0}, ` +
          `encrypted=${report?.transcript.encrypted ?? false}, identified=${report?.identified !== undefined}`,
      );
      res.status(202).json({ success: true });

      const run =
        call.callType === CallType.HEADLESS
          ? noteTakerTranscriptService.processTranscript(call, report)
          : transcriptService.processCallWithSummary(callId, callMessage!.messageId, report);
      void run.catch((error) => logger.error(`[${callId}] transcript_processing_failed`, error));
    } catch (error) {
      logger.error(`[${callId}] transcript_ready_failed`, error);
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Failed to accept transcript' });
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
   */
  callSession = async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    res.set('Cache-Control', 'no-store');

    const parsed = callSessionBodySchema.safeParse(req.body);
    if (!callId || !parsed.success) {
      res.status(400).json({ success: false, error: 'callId, publicKey and dispatchId are required' });
      return;
    }

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }
      if (!SESSION_CALL_STATUSES.has(call.status as CallStatus)) {
        logger.warn(`[${callId}] agent_call_session_refused | reason=call_status, status=${call.status}`);
        res.status(409).json({ success: false, error: 'Call is not running' });
        return;
      }

      const { dispatchId, publicKey, transitKeyVersion, transcriptEncryption } = parsed.data;
      const claim = await redisService.claimAgentDispatch(dispatchId, callId, publicKey, AGENT_DISPATCH_CLAIM_TTL_SECONDS);
      if (claim !== 'claimed_by_caller') {
        // `unknown` (not recorded for this call) may just mean the record hasn't landed yet,
        // so the agent retries it briefly; `claimed` by another key is final.
        logger.warn(`[${callId}] agent_call_session_refused | reason=dispatch_${claim}, dispatch_id=${dispatchId}`);
        res.status(403).json({ success: false, error: 'Dispatch not recognised', reason: `dispatch_${claim}` });
        return;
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
        res.json({ success: true, encrypted: false, ...transcript });
        return;
      }

      if (encryption.encryptedKey) {
        logger.info(`[${callId}] agent_call_session_issued | encrypted=true, source=service, ${logTranscript}, dispatch_id=${dispatchId}`);
        res.json({ success: true, encrypted: true, encryptedKey: encryption.encryptedKey, ...transcript });
        return;
      }
      const sealedKey = callEncryptionService.sealKeyForAgent(callId, encryption.key, publicKey);
      logger.info(`[${callId}] agent_call_session_issued | encrypted=true, ${logTranscript}, dispatch_id=${dispatchId}`);
      res.json({ success: true, encrypted: true, sealedKey, ...transcript });
    } catch (error) {
      if (error instanceof AgentTranscriptKeyRequiredError) {
        // Final: an agent that can't seal the transcript must not join, and retrying can't change it.
        logger.warn(`[${callId}] agent_call_session_refused | reason=transcript_key_required`);
        res.status(403).json({ success: false, error: 'This agent cannot encrypt the transcript', reason: 'transcript_key_required' });
        return;
      }
      logger.error(`[${callId}] agent_call_session_failed`, error);
      res.status(500).json({ success: false, error: 'Failed to open call session' });
    }
  };

  /**
   * GET /internal/transcription-agent/:callId/my-tickets
   * Get tickets assigned to a specific user (by userId)
   * Query params: userId, status (optional), limit (optional, default 10)
   */
  getMyTickets = async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    const { userId, status, limit = '10' } = req.query;

    try {
      if (!callId) {
        res.status(400).json({ success: false, error: 'callId is required' });
        return;
      }

      if (!userId || typeof userId !== 'string') {
        res.status(400).json({ success: false, error: 'userId is required' });
        return;
      }

      logger.info(`[GetMyTickets] Fetching tickets for user ${userId} in call ${callId}`);

      const db = DatabaseClient.getInstance();

      // Get call to verify it exists and get project context
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.error(`[GetMyTickets] Call not found: ${callId}`);
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }

      // The agent's key is shared, so only answer for someone who is actually in this call.
      const isInCall = userId === call.createdByUserId || (await repositories.calls.findParticipant(call.id, userId)) !== null;
      if (!isInCall) {
        logger.warn(`[GetMyTickets] Refused: user ${userId} is not a participant of call ${callId}`);
        res.status(403).json({ success: false, error: 'User is not a participant of this call' });
        return;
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

      res.json({
        success: true,
        tickets,
        count: tickets.length,
      });
    } catch (error) {
      logger.error(`[GetMyTickets] Failed to get tickets for call ${callId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to get tickets' });
    }
  };

  /**
   * GET /internal/transcription-agent/:callId/search-users
   * Search users by name for AI assistant invite feature
   * Query params: q (search query), limit (optional, default 5), excludeUserIds (optional array of user IDs to exclude)
   */
  searchUsers = async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    const { q, limit = '5', excludeUserIds } = req.query;

    try {
      if (!callId) {
        res.status(400).json({ success: false, error: 'callId is required' });
        return;
      }

      if (!q || typeof q !== 'string' || q.trim().length < 2) {
        res.status(400).json({ success: false, error: 'Search query (q) of at least 2 characters is required' });
        return;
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

      res.json({
        success: true,
        users,
        count: users.length,
      });
    } catch (error) {
      logger.error(`[SearchUsers] Failed to search users for call ${callId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to search users' });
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
