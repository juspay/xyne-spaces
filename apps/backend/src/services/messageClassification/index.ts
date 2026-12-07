import { z } from 'zod';
import {
  OrgLLMServiceAccountPurpose,
  isHumanApplied,
  parseAppliedTags,
  serializeAppliedTags,
  type AppliedTag,
  type ThreadTypeEntry,
  derive,
} from '@xyne/shared';
import { readFacts } from '@/database/readFacts';
import { chatCompletion, chatCompletionSealed } from '@/services/llm/llmTransport';
import { sealedJson, shaped, type ShapedSealed } from '@/services/llm/sealedPrompt';
import { isEgressGatewayOn, type SealedChatMessage } from '@/services/encryption/egress';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { logLLMCallStart, logLLMError, logLLMSuccess } from '@/agents/agentLogger';
import {
  orgLLMCredentialService,
  type OrgLLMCredential,
} from '@/services/orgLLMCredentialService';
import { vespaQueue } from '@/queues/vespaQueue';
import { messageSchema } from '@/vespa/src/types';
import { buildClassifierPrompt } from './prompt';
import { getThreadTypeVocabulary } from './vocabulary';

const TAG = '[MessageClassification]';

/**
 * Minimum thread size to classify. 1 by default: the queue defers every thread to midnight
 * and dedupes per thread, so a short thread costs one call for its whole life — the
 * threshold no longer buys anything, and a one-message thread still has a clear type.
 */
export const MIN_THREAD_SIZE = config.messageClassification.minThreadSize;

/** Upper bound on messages sent to the model in one pass. */
const MAX_THREAD_CONTEXT = 60;

/**
 * How many earlier messages from the same DM to send as background.
 *
 * People do not reply in threads in a DM — they just keep typing — so a DM "thread" is
 * usually one message with nothing under it. Classifying that in isolation is guessing: "can
 * you check this?" is a REQUEST or a QUESTION depending entirely on what came before it.
 *
 * Channels do not get this. There a thread is a real thread and its own replies are the
 * context; pulling in unrelated channel chatter would add noise, not signal.
 */
const DM_CONTEXT_MESSAGES = config.messageClassification.dmContextMessages;

/** scopeType values that mean "no one uses threads here". */
const DM_SCOPES = new Set(['DM', 'GROUP_DM']);

/** A ticket description can be pages long; the opening is where the intent lives. */
const TICKET_DESCRIPTION_LIMIT = 1000;

/**
 * A message body or ticket description for the input: sealed, its HTML stripped inside the
 * compose that builds the JSON (never here).
 */
const strippedText = (value: Parameters<typeof shaped>[0], maxLength?: number): ShapedSealed =>
  shaped(value, { steps: ['stripHtml'], ...(maxLength !== undefined ? { maxLength } : {}) });

/** Which of these sealed bodies have visible text (a fact): empty ones are not sent. */
async function withText<T extends { content: Parameters<typeof shaped>[0] }>(rows: T[], workspaceId: string): Promise<T[]> {
  if (rows.length === 0) return rows;
  const facts = await readFacts('Message', rows, { content: { textIsEmpty: derive.textIsEmpty } }, workspaceId);
  return rows.filter((_, index) => facts[index]?.content?.textIsEmpty === false);
}

export interface ClassifyThreadResult {
  tagged: number;
  threadType?: string | null;
  skipped?: string;
}

/**
 * Has a person ruled on this thread's tags?
 *
 * A curated thread is never sent to the model again — not to protect cost, but because a
 * re-run would argue with a decision someone already made. Three things count as a ruling:
 *
 *  - the column is non-null but holds no tags: the legacy '[]' a clear used to write
 *  - any tag is tombstoned: someone removed it, and a removal is the one edit that leaves
 *    no other trace, so re-deriving would hand it straight back
 *  - any VOCABULARY tag was applied by hand: a person picked the type themselves
 *
 * A free-form tag deliberately does NOT count. Inventing "gateway-timeout" says nothing
 * about whether ISSUE is right or whether HOW_TO should appear once the fix is posted — and
 * the classifier can only ever emit vocabulary names, so it cannot touch the free-form one.
 */
const isCurated = (
  raw: string | null,
  tags: AppliedTag[],
  vocabulary: readonly ThreadTypeEntry[],
): boolean => {
  if (raw === null) return false;
  if (tags.length === 0) return true;

  const known = new Set(vocabulary.map(entry => entry.name));
  return tags.some(
    tag => tag.removed === true || (isHumanApplied(tag) && known.has(tag.name)),
  );
};

/**
 * Enough has been said since the last pass to be worth another look.
 *
 * `max(at)` across the thread's tags IS the last-classification time, so no extra column is
 * needed to remember it. The floor stops a one-word "thanks" buying a model call.
 */
const MIN_NEW_MESSAGES_TO_RECLASSIFY = config.messageClassification.minNewMessages;

const newMessagesSince = (tags: AppliedTag[], messages: { createdAt: Date }[]): number => {
  const lastPass = Math.max(0, ...tags.map(tag => tag.at));
  // A legacy tag carries at:0, which would make every message look new. Treating it as
  // "never classified" is right: nothing is known about when it was tagged.
  return messages.filter(message => message.createdAt.getTime() > lastPass).length;
};

/**
 * Classify a thread in one LLM call and apply the results.
 *
 * The model returns thread types, each citing the messages that evidence it. Both halves are
 * stored: the types land on the conversation, and every cited message gets the types it is
 * the source for — so a chip on a thread can always be traced to the message that caused it.
 *
 * Everything the classifier writes is AI-applied and approved; a person's tags carry their
 * own provenance and are never touched here.
 *
 * Writes go through Prisma (no client context in a worker); Zero replicates to clients.
 */
export async function classifyAndTagThread(conversationId: string): Promise<ClassifyThreadResult> {
  const conversation = await db.conversation.findUnique({
    where: { conversationId },
    select: {
      conversationId: true,
      initialMessageId: true,
      channelId: true,
      createdAt: true,
      workspaceId: true,
      threadType: true,
    },
  });
  if (!conversation) {
    return { tagged: 0, skipped: 'conversation-not-found' };
  }

  const channel = await db.channel.findUnique({
    where: { id: conversation.channelId },
    select: { id: true, workspaceId: true, scopeType: true },
  });
  if (!channel) {
    return { tagged: 0, skipped: 'no-channel' };
  }

  // The vocabulary is per workspace and editable at runtime, so it is fetched once and
  // threaded through everything below: the freeze check needs it to tell a vocabulary tag
  // from a free-form one, and the same list generates the prompt AND validates what comes
  // back. Building the prompt from one list and checking answers against another is how a
  // workspace ends up with every model answer silently dropped.
  const vocabulary = await getThreadTypeVocabulary(channel.workspaceId);

  // A workspace whose vocabulary is empty has not set one up, or has removed everything.
  // Bail rather than prompt the model with no types: it would either invent names that fail
  // validation and get dropped, or return nothing, and either way every thread would cost an
  // LLM call to achieve nothing.
  if (vocabulary.length === 0) {
    return { tagged: 0, skipped: 'no-vocabulary' };
  }

  const existingTags = parseAppliedTags(conversation.threadType);
  if (isCurated(conversation.threadType, existingTags, vocabulary)) {
    return { tagged: 0, skipped: 'curated-by-hand' };
  }

  // A ticket's title and description are usually the clearest statement of what the thread
  // is about — someone wrote them deliberately, unlike the conversation itself. Fetched
  // before the size guard: a thread created FROM a ticket has only a SYSTEM notice in it,
  // so it would otherwise bail as too short with its best signal unread.
  const ticket = await db.ticket.findFirst({
    where: { conversationId },
    select: { title: true, description: true },
    orderBy: { createdAt: 'asc' },
  });

  const messages = await db.message.findMany({
    where: {
      conversationId,
      isDeleted: false,
      msgType: { not: 'SYSTEM' },
    },
    select: {
      messageId: true,
      content: true,
      createdAt: true,
      sender: { select: { name: true } },
    },
    // Newest first, reversed below: taking the oldest N would never reach a long thread's
    // recent messages.
    orderBy: { createdAt: 'desc' },
    take: MAX_THREAD_CONTEXT,
  });

  messages.reverse(); // back to chronological — the model is told the thread is in order

  // In a DM, everything before this message in the same conversation window is the context a
  // reader would have had. Fetched from the CHANNEL rather than the conversation, because
  // each top-level DM message opens a conversation of its own.
  const precedingMessages =
    DM_SCOPES.has(channel.scopeType) && DM_CONTEXT_MESSAGES > 0
      ? await db.message.findMany({
          where: {
            // A message has no channel of its own — it reaches one through its conversation.
            conversation: { channelId: channel.id },
            conversationId: { not: conversationId },
            isDeleted: false,
            msgType: { not: 'SYSTEM' },
            createdAt: { lt: messages[0]?.createdAt ?? conversation.createdAt },
          },
          select: {
            content: true,
            createdAt: true,
            sender: { select: { name: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: DM_CONTEXT_MESSAGES,
        })
      : [];
  precedingMessages.reverse();

  // Every message is offered as context: the model is classifying the thread, and it needs
  // the whole thing to pick which messages are the evidence for each type.
  // Bodies are sealed: messages with no visible text (a fact) are left out, as before.
  const threadMessages: ClassifierMessage[] = (await withText(messages, channel.workspaceId)).map(m => ({
    id: m.messageId,
    text: strippedText(m.content),
    author_display_name: m.sender?.name ?? 'Unknown',
    timestamp_iso: m.createdAt.toISOString(),
  }));
  const precedingWithText = await withText(precedingMessages, channel.workspaceId);

  if (threadMessages.length < MIN_THREAD_SIZE && !ticket) {
    return { tagged: 0, skipped: 'thread-too-short' };
  }

  // Already classified, and not curated. Worth re-reading only if the thread has actually
  // moved on — otherwise a re-run pays for the same answer.
  if (existingTags.length > 0) {
    const fresh = newMessagesSince(existingTags, messages);
    if (fresh < MIN_NEW_MESSAGES_TO_RECLASSIFY) {
      return { tagged: 0, skipped: 'nothing-new' };
    }
    logger.info(`${TAG} Re-classifying a thread that has grown`, {
      conversationId,
      newMessages: fresh,
      existing: existingTags.map(tag => tag.name),
    });
  }

  // Passed as a fact, not a rule — what it implies lives in the prompt, not in code.
  const rootMessage = await db.message.findUnique({
    where: { messageId: conversation.initialMessageId },
    select: { msgType: true },
  });
  const rootIsBot = rootMessage?.msgType === 'BOT';

  const modelName = config.messageClassification.model;
  const { threadTypes } = await classifyThread(
    {
      thread_messages: threadMessages,
      root_is_bot: rootIsBot,
      // Deliberately WITHOUT ids. These are not part of the thread and must never be cited
      // as evidence — a citation is written back onto the message, and tagging someone
      // else's unrelated DM line would be wrong and would surface as a stray evidence chip.
      ...(precedingMessages.length > 0 && {
        preceding_messages: precedingWithText.map(m => ({
          text: strippedText(m.content),
          author_display_name: m.sender?.name ?? 'Unknown',
          timestamp_iso: m.createdAt.toISOString(),
        })),
      }),
      ...(ticket && {
        ticket: {
          title: ticket.title,
          description: strippedText(ticket.description, TICKET_DESCRIPTION_LIMIT),
        },
      }),
    },
    null,
    channel.workspaceId,
    modelName,
    vocabulary,
  );

  const now = Date.now();

  // Everything the model produced, merged onto what is already there. A tag with no cited
  // message still counts for the thread — a type derived from the ticket has no message
  // behind it.
  //
  // The classifier's answer REPLACES its own previous answer; anything a person touched is
  // kept exactly as it is.
  //
  // Additive-only was wrong, and wrong in the direction that decays: a pass can misread a
  // thread — "what is hydration here?" is a question, not an explanation — and under an
  // additive merge that mistake was permanent, because nothing else ever removes a tag. Every
  // re-read was another chance to add one and never a chance to correct one, so on a long
  // thread precision could only fall. Superseding lets the model take a tag back when the
  // thread turns out not to be that after all.
  //
  // A tag that survives a re-run keeps its ORIGINAL timestamp, so the tooltip goes on meaning
  // "first tagged" rather than silently becoming "last classified".
  //
  // Dropped tags are DELETED rather than tombstoned. A tombstone means "a person took this
  // off", which isCurated reads as "stop classifying this thread" — so tombstoning here would
  // let the classifier freeze a thread by correcting itself.
  //
  // No evidence pointer on the thread. The model's citations decide which MESSAGES get the
  // tag, and that is the whole record: to see why a thread is an ISSUE you look at which of
  // its messages carry ISSUE — messages the thread view has already loaded. A pointer here
  // would duplicate that into a column replicated to every client, and nothing read it.
  const returned = new Map(threadTypes.map(type => [type.name, type]));
  const threadTags: AppliedTag[] = [];
  for (const tag of existingTags) {
    // Human decisions — an added tag, or a tombstone for one someone removed — outrank the
    // model and are never superseded by it.
    if (isHumanApplied(tag) || tag.removed) {
      threadTags.push(tag);
      continue;
    }
    // Its own earlier tag: kept only if it still stands this time, and kept with the
    // timestamp it was first applied.
    if (returned.has(tag.name)) threadTags.push(tag);
  }
  const already = new Set(threadTags.map(tag => tag.name));
  for (const type of threadTypes) {
    if (already.has(type.name)) continue;
    threadTags.push({ name: type.name, at: now });
  }

  // Inverted: messageId -> the types it is the evidence for. A message can justify several
  // types, and a type can cite several messages, so this is many-to-many.
  const byMessage = new Map<string, AppliedTag[]>();
  for (const type of threadTypes) {
    for (const messageId of type.sourceMessageIds) {
      const tags = byMessage.get(messageId) ?? [];
      // The tag alone: which messages evidence a type IS the record, so nothing points back.
      // The model's citations decide which messages land here, and that is the whole trail —
      // reading it back is a matter of asking which messages carry the name.
      tags.push({ name: type.name, at: now });
      byMessage.set(messageId, tags);
    }
  }

  // Every message in the thread is reconciled, not only the newly cited ones. A message that
  // was evidence last time and is not cited now must LOSE that tag, or clicking a thread's
  // chip would still surface it — the thread would say it is not a WHAT_IS while one of its
  // messages went on claiming to be the proof that it is.
  let tagged = 0;
  for (const message of messages) {
    const tags = byMessage.get(message.messageId) ?? [];
    const changed = await writeMessageTags(message.messageId, tags);
    // Only re-feed what actually moved: a thread of sixty messages would otherwise queue
    // sixty Vespa writes on every pass to change two of them.
    if (changed) await refeedToVespa(message.messageId, conversation.workspaceId);
    tagged += tags.length;
  }

  const nextThreadType = threadTags.length > 0 ? serializeAppliedTags(threadTags) : null;
  if (nextThreadType) {
    await db.conversation.update({
      where: { conversationId },
      data: { threadType: nextThreadType },
    });
    // The root message doc is the one carrying the thread type, so it needs refeeding even
    // if its own tags didn't change.
    await refeedToVespa(conversation.initialMessageId, conversation.workspaceId);
  }

  return { tagged, threadType: nextThreadType };
}

/**
 * Push a message back into Vespa so its acts become searchable.
 *
 * Explicit because Prisma writes bypass the Zero side-effect layer that normally queues
 * these. Failures are swallowed — an unindexed tag is not worth failing classification for.
 */
async function refeedToVespa(messageId: string, workspaceId: string | null): Promise<void> {
  try {
    await vespaQueue.addJob({
      schema: messageSchema,
      jobType: 'feed',
      docId: messageId,
      userId: 'system',
      ...(workspaceId ? { workspaceId } : {}),
    });
  } catch (error) {
    logger.error(`${TAG} Failed to queue Vespa refeed`, { messageId, error });
  }
}

/**
 * Set the classifier's evidence tags on a message to `tags`, leaving human ones alone.
 *
 * The same supersede rule the thread uses, for the same reason: the model's previous answer
 * about this message is replaced by its current one, so a citation it no longer stands behind
 * stops claiming to be evidence. What a PERSON put on the message — or took off it — outranks
 * the model and survives untouched.
 *
 * `tags` may be empty, which is how a message that is no longer cited is cleared.
 *
 * Returns whether anything actually changed, so the caller can skip re-feeding Vespa for the
 * messages this pass did not move.
 */
async function writeMessageTags(messageId: string, tags: AppliedTag[]): Promise<boolean> {
  const message = await db.message.findUnique({
    where: { messageId },
    select: { messageActs: true },
  });
  if (!message) {
    logger.warn(`${TAG} Model cited a message that no longer exists`, { messageId });
    return false;
  }

  const existing = parseAppliedTags(message.messageActs);
  // Nothing to do, and nothing was ever done: skip the write rather than rewrite '[]' onto
  // every untagged message in the thread on every pass.
  if (existing.length === 0 && tags.length === 0) return false;

  const returned = new Set(tags.map(tag => tag.name));
  const kept = existing.filter(tag => isHumanApplied(tag) || tag.removed || returned.has(tag.name));
  const already = new Set(kept.map(tag => tag.name));
  const merged = [...kept, ...tags.filter(tag => !already.has(tag.name))];

  const next = serializeAppliedTags(merged);
  if (next === serializeAppliedTags(existing)) return false;

  await db.message.update({
    where: { messageId },
    data: { messageActs: next },
  });
  return true;
}

// ─── LLM invocation ──────────────────────────────────────────────────────────────

/** Log prefix, kept aligned with the other agents in agentLogger's output. */
const AGENT_NAME = 'MessageClassifier';

/** The LiteLLM key's parallel-request limit is shared with entity extraction, so 429s are
 *  expected and transient — back off rather than burn a Bull attempt. */
const RATE_LIMIT_MAX_RETRIES = 6;

/** Generous — a 60-message thread on a loaded endpoint is not fast. */
const REQUEST_TIMEOUT_MS = 300_000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * One chat-completions call, single-shot with no tools, through chatCompletion (the input
 * holds sealed message bodies). Temperature 0, and glm's <think> trace off (entity extraction
 * went 45s -> 7.7s); a 429 is retried with backoff, since the key's parallel-request limit is
 * shared with entity extraction.
 */
async function callLiteLLM(
  credential: OrgLLMCredential,
  model: string,
  messages: SealedChatMessage[],
  workspaceId: string,
): Promise<string> {
  // OpenAI 400s on unrecognised body params, so the toggle is gated on the model.
  const supportsThinkingToggle = /glm/i.test(model);

  // agentLogger's direct-call entry points, so this reads like every other agent in logs.
  logLLMCallStart(AGENT_NAME, model, 'ORG_LITELLM_SERVICE_ACCOUNT');

  for (let attempt = 0; ; attempt++) {
    try {
      const { content } = await chatCompletion({
        credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
        model,
        messages,
        workspaceId,
        // Classification wants determinism, not variety.
        options: {
          temperature: 0,
          ...(supportsThinkingToggle && { chat_template_kwargs: { enable_thinking: false } }),
        },
        timeoutMs: REQUEST_TIMEOUT_MS,
        operation: AGENT_NAME,
      });
      logLLMSuccess(AGENT_NAME, content);
      return content;
    } catch (error) {
      const rateLimited = error instanceof Error && error.message.endsWith('answered 429');
      if (rateLimited && attempt < RATE_LIMIT_MAX_RETRIES) {
        // Exponential backoff with jitter: 1.5s, 3s, 6s, ... capped at 30s.
        const waitMs = Math.min(30_000, 1500 * 2 ** attempt) + Math.floor(Math.random() * 500);
        logger.warn(`${TAG} Rate limited, backing off`, { attempt: attempt + 1, waitMs, model });
        await sleep(waitMs);
        continue;
      }
      logLLMError(AGENT_NAME, error);
      throw error;
    }
  }
}

/**
 * callLiteLLM through the egress gateway, for a reply the backend does not open: the encryption
 * service reads its thread types as classifyThread does (`threadTypesReply`). Null when the reply
 * does not parse. Same request and 429 backoff as callLiteLLM.
 */
async function callLiteLLMSealed(
  credential: OrgLLMCredential,
  model: string,
  messages: SealedChatMessage[],
  workspaceId: string,
): Promise<{ threadTypes: unknown } | null> {
  const supportsThinkingToggle = /glm/i.test(model);

  logLLMCallStart(AGENT_NAME, model, 'ORG_LITELLM_SERVICE_ACCOUNT');

  for (let attempt = 0; ; attempt++) {
    try {
      const { facts } = await chatCompletionSealed({
        credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
        model,
        messages,
        workspaceId,
        answer: 'thread-types',
        derive: ['threadTypesReply'],
        options: {
          temperature: 0,
          ...(supportsThinkingToggle && { chat_template_kwargs: { enable_thinking: false } }),
        },
        timeoutMs: REQUEST_TIMEOUT_MS,
        operation: AGENT_NAME,
      });
      logger.info(`${TAG} LLM answered`, { sealed: true });
      return (facts.threadTypesReply ?? null) as { threadTypes: unknown } | null;
    } catch (error) {
      const rateLimited = error instanceof Error && error.message.endsWith('answered 429');
      if (rateLimited && attempt < RATE_LIMIT_MAX_RETRIES) {
        const waitMs = Math.min(30_000, 1500 * 2 ** attempt) + Math.floor(Math.random() * 500);
        logger.warn(`${TAG} Rate limited, backing off`, { attempt: attempt + 1, waitMs, model });
        await sleep(waitMs);
        continue;
      }
      logLLMError(AGENT_NAME, error);
      throw error;
    }
  }
}

interface ClassifierMessage {
  id: string;
  /** The sealed body, HTML stripped inside the compose that builds the input. */
  text: ShapedSealed;
  author_display_name: string;
  timestamp_iso: string;
}

interface ClassifierInput {
  thread_messages: ClassifierMessage[];
  /** True when a bot or automated system opened the thread. Gates the ALERT type. */
  root_is_bot: boolean;
  /**
   * Earlier DM messages, for context only. No ids, so they cannot be cited — see where this
   * is built. Absent for channel threads.
   */
  preceding_messages?: Omit<ClassifierMessage, 'id'>[];
  /** Present when the thread was turned into a ticket. */
  ticket?: { title: string; description: ShapedSealed };
}

/** One thread type the model returned, with the messages it says justify it. */
export interface ClassifiedType {
  name: string;
  /** Always ids that were actually sent. Empty when the type came from the ticket. */
  sourceMessageIds: string[];
}

interface Classification {
  /** The thread as a whole — a thread can be several things at once. */
  threadTypes: ClassifiedType[];
}

/** No more than this many citations per type, matching what the prompt asks for. */
const MAX_SOURCES_PER_TYPE = 3;

// Lenient on purpose: the model's raw shape is untrusted. Anything unrecognised is dropped
// rather than failing the whole job. Both the current object form and a bare list of names
// are accepted — a smaller model asked for objects will sometimes answer with strings.
const RawTypeSchema = z.union([
  z.string(),
  z.object({
    name: z.string().nullish(),
    // Tolerate a bare string as well as an array: models collapse single-element arrays
    // even when the schema asks for one.
    sourceMessageIds: z.union([z.string(), z.array(z.string())]).nullish(),
  }),
]);

const RawOutputSchema = z.object({
  threadTypes: z.union([RawTypeSchema, z.array(RawTypeSchema)]).nullish(),
});

const asArray = <T,>(value: T | T[] | null | undefined): T[] =>
  Array.isArray(value) ? value : value == null ? [] : [value];

/**
 * Coerce onto the closed vocabulary. Near-misses (case, hyphens, whitespace) are worth
 * normalising; guessing at genuinely unknown values is not, so those become null.
 */
const coerce = (raw: string | null | undefined, valid: Set<string>): string | null => {
  if (!raw) return null;
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return valid.has(normalized) ? normalized : null;
};

/**
 * The key minted for this classifier alone, so its rate limit and spend are its own. Env
 * rather than an org service-account row: one key for the worker, nothing to provision.
 */
const dedicatedCredential = (): OrgLLMCredential | null => {
  const { threadTypeClassificationApiKey: apiKey, baseUrl } = config.litellm;
  if (!apiKey || !baseUrl) return null;
  return { apiKey, baseUrl, defaultModel: null, purpose: OrgLLMServiceAccountPurpose.DEFAULT };
};

async function classifyThread(
  input: ClassifierInput,
  projectId: string | null,
  workspaceId: string,
  modelName: string,
  vocabulary: readonly ThreadTypeEntry[],
): Promise<Classification> {
  const credential =
    dedicatedCredential() ??
    (projectId
      ? await orgLLMCredentialService.getCredentialByProjectId(
          projectId,
          OrgLLMServiceAccountPurpose.DEFAULT,
        )
      : await orgLLMCredentialService.getCredentialByWorkspaceId(
          workspaceId,
          OrgLLMServiceAccountPurpose.DEFAULT,
        ));
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  // The input holds sealed bodies: its JSON is built by a compose, sent as one sealed part.
  const userInput = await sealedJson(input, { workspaceId, indent: 2 });
  const messages: SealedChatMessage[] = [
    { role: 'system', content: buildClassifierPrompt(vocabulary) },
    { role: 'user', content: userInput },
  ];

  let parsed: z.infer<typeof RawOutputSchema>;
  if (isEgressGatewayOn()) {
    // The reply is not opened here: the encryption service reads it as below (threadTypesReply).
    const reply = await callLiteLLMSealed(credential, modelName, messages, workspaceId);
    if (!reply) throw new Error('Thread type classifier reply is not valid JSON of the expected shape');
    parsed = RawOutputSchema.parse(reply);
  } else {
    const output = await callLiteLLM(credential, modelName, messages, workspaceId);

    // Strip reasoning blocks and pull the first JSON object out — models wrap output in
    // prose or fences no matter how firmly the prompt says not to.
    const cleaned = output.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    parsed = RawOutputSchema.parse(JSON.parse(jsonMatch ? jsonMatch[0] : cleaned));
  }

  // Only ids that were actually sent. Blocks a hallucinated citation, which would otherwise
  // become a Prisma update against a message that does not exist.
  const sentIds = new Set(input.thread_messages.map(m => m.id));
  const validThreadTypes = new Set(vocabulary.map(entry => entry.name));

  const threadTypes: ClassifiedType[] = [];
  const seen = new Set<string>();

  for (const raw of asArray(parsed.threadTypes)) {
    const rawName = typeof raw === 'string' ? raw : raw.name;
    const name = coerce(rawName, validThreadTypes);
    if (!name) {
      logger.warn('[MessageClassifier] Unusable thread type; dropping', { returned: rawName });
      continue;
    }
    // A model asked for several types will sometimes repeat one; first citation wins.
    if (seen.has(name)) continue;
    seen.add(name);

    const cited = typeof raw === 'string' ? [] : asArray(raw.sourceMessageIds);
    const sourceMessageIds = [...new Set(cited)]
      .filter(id => {
        if (sentIds.has(id)) return true;
        logger.warn('[MessageClassifier] Type cited an unknown message id; dropping citation', {
          type: name,
          returned: id,
        });
        return false;
      })
      .slice(0, MAX_SOURCES_PER_TYPE);

    threadTypes.push({ name, sourceMessageIds });
  }

  if (threadTypes.length === 0) {
    logger.warn('[MessageClassifier] Model returned no usable thread type', {
      returned: parsed.threadTypes,
    });
  }

  return { threadTypes };
}
