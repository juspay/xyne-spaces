import { runComposeTemplate, runExtractors, runIngestParser } from '@xyne/transform';
import { isComposeTemplateName, isIngestParserName, type IngestResult } from '@xyne/spec';
import { api, EXTRACTORS, type ExtractorName } from '@xyne/spec';
import type { ZodError } from 'zod';
import { ChatController } from '@/apps/controllers/chatController';
import { unifiedDMService } from '@/bots/unified/services/unified-dm-service';
import { handleClawCallback } from '@/automations/routes/claw-callback.handler';
import { handleAutoDraftCallback } from '@/controllers/autodraftCallback.handler';
import { handleClawCallAiCallback } from '@/controllers/clawCallAiCallback.handler';
import { handleDeskReportCallback } from '@/controllers/deskReportCallback.handler';
import { handleDeskThreadCanvasCallback } from '@/controllers/deskThreadCanvasCallback.handler';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { addReactionAsUser } from '@/services/reactionService';
import { coerceTwinReplyDraft, createTwinReplyDraft, destinationNameLookup } from '@/services/twinReplyDraftService';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { replaceBlocksDiff } from '@/utils/canvasContentWriter';
import { logger } from '@/utils/logger';
import { handleWorkflowClawCallback } from '@/workflowsV2/agents/callback';
import { getServerEditor, YSweetHttpError } from '@/utils/ysweetUtils';
import { s2sKey } from './sdlc.controller';
import { clawService } from './clawService';

// ─── The S2S routes app.ts wrote inline (/internal/postAsUser, /internal/content/..., the ──────
// ─── Claw run callbacks), with the same key check (INTERNAL_S2S_KEY) and ──
// ─── the same answers. The bodies can carry message plaintext: never log them. ──────────────────

const options = { checks: { s2sKey } };

const clawOptions = { checks: { clawService } };

/** POST /internal/postAsUser: a USER message posted for the human `userId` (never a BOT one). 201. */
export const internalPostAsUser = controller(api.internal.postAsUser, options, async ({ body }, reply) => {
  const result = await new ChatController().postAsUser(body);
  reply.status(201);
  return result;
});

/** POST /internal/reactAsUser: adds `emojiName` to `messageId` as `userId`. */
export const internalReactAsUser = controller(api.internal.reactAsUser, options, async ({ body }) => {
  try {
    const { messageId, emojiName, userId } = (body ?? {}) as {
      messageId?: string;
      emojiName?: string;
      userId?: string;
    };

    if (!messageId || !emojiName || !userId) {
      throw new ContractError(400, { error: 'messageId, emojiName and userId are required' });
    }
    const emoji = emojiName.trim();
    if (!emoji || emoji.length > 100) {
      throw new ContractError(400, { error: 'Invalid emoji name' });
    }

    const reactions = await addReactionAsUser(messageId, userId, emoji);
    logger.info(`[reactAsUser] ${emoji} as user ${userId} on message ${messageId}`);
    return { success: true as const, reactions };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in reactAsUser:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

// The encryption service's EXTRACTOR_URL (XYNE-67075): it decrypts, then sends the plaintext here
// for @xyne/transform to extract facts (transform-request for client-encrypted writes, derive-facts
// for tx.read / readFacts) or compose a value, and encrypts what comes back. Prod and the local
// merged stack use these routes; client-encrypted writes and the migration gateway's ingest need them.
const knownExtractors = new Set<string>(EXTRACTORS);
const isExtractItem = (item: unknown): item is { text: string; extractors: ExtractorName[] } => {
  const { text, extractors } = (item ?? {}) as { text?: unknown; extractors?: unknown };
  return (
    typeof text === 'string' &&
    Array.isArray(extractors) &&
    extractors.every((name): name is ExtractorName => typeof name === 'string' && knownExtractors.has(name))
  );
};

/**
 * POST /internal/content/extract: a single value, what the encryption service called before
 * extract-batch; kept until every encryption deployment calls extract-batch, then delete.
 */
export const internalContentExtract = controller(api.internal.contentExtract, options, async ({ body }) => {
  if (!isExtractItem(body)) {
    throw new ContractError(400, { error: 'Bad request', message: 'text must be a string and extractors known extractor names' });
  }
  return runExtractors(body.text, body.extractors);
});

/**
 * POST /internal/content/extract-batch: `{ items: [{ text, extractors }] }` → `{ results: [<facts
 * per item, in order>] }`: all of a request's values in one call. A bad item fails the whole
 * call, naming its `index`.
 */
export const internalContentExtractBatch = controller(api.internal.contentExtractBatch, options, async ({ body }) => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items)) {
    throw new ContractError(400, { error: 'Bad request', message: 'items must be an array' });
  }
  const index = items.findIndex(item => !isExtractItem(item));
  if (index !== -1) {
    throw new ContractError(400, {
      error: 'Bad request',
      message: `items[${index}]: text must be a string and extractors known extractor names`,
      index,
    });
  }
  const valid = items as { text: string; extractors: ExtractorName[] }[];
  return { results: valid.map(({ text, extractors }) => runExtractors(text, extractors)) };
});

/**
 * POST /internal/content/compose-batch (TEMPORARY, XYNE-67075, like extract-batch): the
 * transformer the encryption service calls with decrypted inputs to build a value the backend
 * stores but cannot build itself (a forward's XML; see COMPOSE_TEMPLATES).
 * `{ items: [{ template, inputs }] }` → `{ results: [<built value per item, in order>] }`. A bad
 * item fails the whole call, naming its `index`; the message names the template or the input
 * path, never a value.
 */
export const internalContentComposeBatch = controller(api.internal.contentComposeBatch, options, async ({ body }) => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items)) {
    throw new ContractError(400, { error: 'Bad request', message: 'items must be an array' });
  }
  const results: string[] = [];
  for (const [index, item] of items.entries()) {
    const { template, inputs } = (item ?? {}) as { template?: unknown; inputs?: unknown };
    if (!isComposeTemplateName(template)) {
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: unknown compose template`, index });
    }
    let built: string;
    try {
      built = runComposeTemplate(template, inputs);
    } catch (error) {
      // The input paths of a shape mismatch; otherwise the template refused inputs of the
      // right shape (a forward edit of content that is not a forward). Never the error's own
      // message: it could quote an input.
      // Checked by shape, not instanceof: @xyne/shared's zod may be another module instance.
      const issues = (error as Partial<ZodError> | null)?.name === 'ZodError' ? (error as ZodError).issues : undefined;
      const message = issues
        ? `inputs do not match template ${template} (${issues.map(issue => issue.path.join('.') || '(root)').join(', ')})`
        : `template ${template} cannot be built from these inputs`;
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: ${message}`, index });
    }
    results.push(template === 'callSummary' || template === 'canvasMarkdown' ? await withLiveDocUpdate(built, inputs) : built);
  }
  return { results };
});

/**
 * POST /internal/content/ingest-batch: the transformer the encryption service calls for the
 * migration gateway's `ingest`, with what an importer read (a source page or an uploaded file)
 * already decrypted. `{ items: [{ parser, input, context }] }` → `{ results: [{ items: [{ facts,
 * values }], state? } per item, in order] }`; the service encrypts the values before the
 * importer sees them. A bad item fails the whole call, naming its `index` and parser, never a
 * value: a validation message can quote the input.
 */
export const internalContentIngestBatch = controller(api.internal.contentIngestBatch, options, async ({ body }) => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items)) {
    throw new ContractError(400, { error: 'Bad request', message: 'items must be an array' });
  }
  const results: IngestResult[] = [];
  for (const [index, item] of items.entries()) {
    const { parser, input, context } = (item ?? {}) as { parser?: unknown; input?: unknown; context?: unknown };
    if (!isIngestParserName(parser)) {
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: unknown ingest parser`, index });
    }
    try {
      // runIngestParser checks the context and its own result against the parser's rules.
      results.push(runIngestParser(parser, input, context));
    } catch {
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: input does not match parser ${parser}`, index });
    }
  }
  return { results };
});

/**
 * callSummary's or canvasMarkdown's output plus `update`: the live doc's change to its markdown's blocks (Yjs v1,
 * base64), for the encryption service to encrypt. Without it the summary reaches the doc through
 * an editor's browser.
 */
async function withLiveDocUpdate(built: string, inputs: unknown): Promise<string> {
  const { canvasId } = inputs as { canvasId?: unknown };
  if (typeof canvasId !== 'string') return built;
  try {
    const summary = JSON.parse(built) as { markdown: string };
    const blocks = await getServerEditor().tryParseMarkdownToBlocks(summary.markdown);
    const { diff } = await replaceBlocksDiff(canvasId, blocks as BlockNoteBlock[]);
    return JSON.stringify({ ...summary, update: Buffer.from(diff).toString('base64') });
  } catch (error) {
    logger.warn('[compose-batch] canvas markdown without a live doc update', {
      canvasId,
      error: error instanceof YSweetHttpError ? error.message : (error as Error | null)?.name,
    });
    return built;
  }
}

/** POST /internal/getOrCreateDm: the DM channel between `userId` and `targetUserId`. */
export const internalGetOrCreateDm = controller(api.internal.getOrCreateDm, options, async ({ body }) => {
  try {
    const { userId, targetUserId, workspaceId } = (body ?? {}) as {
      userId?: string; targetUserId?: string; workspaceId?: string;
    };
    if (!userId || !targetUserId || !workspaceId) {
      throw new ContractError(400, { error: 'userId, targetUserId and workspaceId are required' });
    }
    const channelId = await unifiedDMService.getOrCreateDirectMessage(userId, targetUserId, workspaceId);
    return { channelId };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[getOrCreateDm] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/** POST /internal/twin-reply-draft: stores a twin reply draft, with its destination's name. */
export const internalTwinReplyDraft = controller(api.internal.twinReplyDraft, options, async ({ body }) => {
  try {
    const parsed = coerceTwinReplyDraft(body);
    if ('error' in parsed) {
      throw new ContractError(400, { error: parsed.error });
    }
    const lookup = destinationNameLookup(parsed.draft);
    if (lookup) {
      try {
        const prisma = DatabaseClient.getInstance();
        if (lookup.field === 'destinationChannelName') {
          const chan = await prisma.channel.findUnique({ where: { id: lookup.id }, select: { name: true } });
          if (chan?.name) parsed.draft.destinationChannelName = chan.name;
        } else {
          const target = await prisma.user.findUnique({ where: { id: lookup.id }, select: { name: true, displayName: true } });
          const name = target?.displayName || target?.name;
          if (name) parsed.draft.destinationUserName = name;
        }
      } catch (err) {
        logger.warn('[twin-reply-draft] destination name resolution failed', err);
      }
    }
    await createTwinReplyDraft(parsed.draft);
    return { ok: true as const };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[twin-reply-draft] create failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/**
 * POST /internal/conversation-access: the conversation-access check for claw. Claw sessions are
 * keyed by conversationId (not userId), so claw must verify the caller may access a conversation
 * before binding its session. Answers whether the conversation exists and whether the user is a
 * member of its channel (or it is a PUBLIC channel in the user's workspace). Spaces owns this ACL.
 */
export const internalConversationAccess = controller(api.internal.conversationAccess, options, async ({ body }) => {
  try {
    const { conversationId, userId } = (body ?? {}) as { conversationId?: string; userId?: string };
    if (!conversationId || !userId) {
      throw new ContractError(400, { error: 'conversationId and userId are required' });
    }
    const prisma = DatabaseClient.getInstance();
    const conv = await prisma.conversation.findUnique({
      where: { conversationId },
      select: { channelId: true },
    });
    if (!conv) {
      return { exists: false, canAccess: false };
    }
    const participant = await prisma.channelParticipant.findUnique({
      where: { channelId_userId: { channelId: conv.channelId, userId } },
      select: { id: true },
    });
    let canAccess = participant !== null;
    if (!canAccess) {
      const channel = await prisma.channel.findUnique({
        where: { id: conv.channelId },
        select: { visibility: true, workspaceId: true },
      });
      if (channel?.visibility === 'PUBLIC') {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
        canAccess = !!user?.workspaceId && user.workspaceId === channel.workspaceId;
      }
    }
    return { exists: true, canAccess };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[conversation-access] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/** POST /internal/email/autodraft-callback/:conversationId/:channelId: Claw's auto-draft result. */
export const internalAutodraftCallback = controller(api.internal.autodraftCallback, options, async ({ params, body }) =>
  handleAutoDraftCallback(params, body),
);

/** POST /internal/desk-report/callback/:channelId/:attachmentId: Claw's desk report result. */
export const internalDeskReportCallback = controller(api.internal.deskReportCallback, options, async ({ params, body }) =>
  handleDeskReportCallback(params, body),
);

/** POST /internal/desk-canvas/callback/:canvasId: Claw's desk thread canvas result. */
export const internalDeskCanvasCallback = controller(api.internal.deskCanvasCallback, options, async ({ params, body }) =>
  handleDeskThreadCanvasCallback(params, body),
);

/** POST /internal/automations/claw-callback/:executionId/:stepName: Claw's result for an automation's parked agent step. */
export const internalAutomationClawCallback = controller(api.internal.automationClawCallback, clawOptions, async ({ params, body }) =>
  handleClawCallback(params, body),
);

/** POST /internal/workflows-v2/claw-callback/:executionId?nodePath=&attempt=&turn=: Claw's result for a workflow's parked agent step. */
export const internalWorkflowClawCallback = controller(api.internal.workflowClawCallback, clawOptions, async ({ params, query, body }) =>
  handleWorkflowClawCallback(params, query, body),
);

/** POST /internal/call-ai/claw-callback/:runKey: Claw's terminal result for a call AI run. */
export const internalCallAiClawCallback = controller(api.internal.callAiClawCallback, clawOptions, async ({ params, body }) =>
  handleClawCallAiCallback(params, body),
);

/** POST /internal/claw/user-profile { userId }: the Spaces profile claw-auth creates its own user row from. */
export const internalClawUserProfile = controller(api.internal.clawUserProfile, clawOptions, async ({ body }) => {
  try {
    const { userId } = (body ?? {}) as { userId?: unknown };
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new ContractError(400, { error: 'userId is required' });
    }
    const user = await DatabaseClient.getInstance().user.findUnique({
      where: { id: userId.trim() },
      select: {
        id: true,
        email: true,
        name: true,
        orgMemberId: true,
        workspaceId: true,
        workspace: { select: { orgId: true } },
      },
    });
    if (!user) {
      throw new ContractError(404, { error: 'User not found' });
    }
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      spacesOrgMemberId: user.orgMemberId || null,
      workspaceId: user.workspaceId || null,
      spacesOrgId: user.workspace?.orgId ?? null,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[claw-internal] user-profile failed', error);
    throw new ContractError(500, { error: 'Internal error' });
  }
});
