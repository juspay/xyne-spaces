import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { searchAnswerSchema } from '../hits.js';

// ── Claw's Vespa tools (/vespaSearch/claw/areas/..., /activity-profile) ──

const text = z.union([z.string(), z.array(z.string())]);
const when = z.union([z.number(), z.string()]);

/**
 * The hit fields Claw's Vespa tools read, as Vespa returns them; the backend drops every other
 * field. Behind the encryption gateway the text fields are workspace-key ciphertext, which the
 * answer step re-encrypts for Claw.
 */
export const clawVespaHitFields = z
  .object({
    docId: z.string(), docType: z.string(), sddocname: z.string(), title: z.string(), xyneId: z.string(),
    description: z.string(), initialMessage: z.string(), fileName: z.string(), filename: z.string(),
    subApp: z.string(), name: z.string(), email: z.string(), channelName: z.string(),
    messageChannelName: z.string(), mailChannelName: z.string(), username: z.string(), userId: z.string(),
    senderId: z.string(), scopeType: z.string(), topic: z.string(), meetingTitle: z.string(),
    meetingSummary: z.string(), subject: z.string(), from: z.string(), status: z.string(), priority: z.string(),
    stage: z.string(), messageType: z.string(), visibility: z.string(), channelId: z.string(),
    conversationId: z.string(), threadId: z.string(), convId: z.string(), messageId: z.string(),
    viewAccessId: z.string(), ticketId: z.string(), metadata: z.string(), clId: z.string(), clFd: z.string(),
    projectId: z.string(), createdBy: z.string(), assignedTo: z.string(), ownerId: z.string(),
    ownerEmail: z.string(), mimeType: z.string(), parentThreadId: z.string(), entity: z.string(), app: z.string(),
    fileType: z.string(), userEmail: z.string(), createdByName: z.string(), assignedToName: z.string(),
    closedByName: z.string(), boardName: z.string(), projectName: z.string(),
    text, chunks: text, claw_chunks: text, tags: text, to: text, cc: text, bcc: text, labels: text,
    attachmentFilenames: text, entityPeople: text, entityProducts: text, entityMerchants: text, generatedTags: text,
    createdAt: when, createdAtTimestamp: when, timestamp: when, updatedAt: when, lastActivityAt: when, dateTime: when,
    memberCount: z.number(), replyCount: z.number(), fileSize: z.number(),
  })
  .partial();

const clawVespaHit = z.object({ relevance: z.number(), fields: clawVespaHitFields });
const countBucket = z.object({ key: z.number(), count: z.number() });
// Terms are answered by their position in the request: an answer never repeats a string the
// caller sent, since the answer step would decrypt one shaped like stored ciphertext.
const termCounts = z.object({ index: z.number(), buckets: z.array(countBucket) });
const areaName = z.string().trim().min(1).max(64);
/** A filter value: one value, or a list for in / nin / containsAny. */
const filterValue = z.union([
  z.string().max(1000),
  z.number(),
  z.boolean(),
  z.array(z.union([z.string().max(1000), z.number()])).max(100),
]);
/** Channel ids (OR'd) and an IST dd/mm/yy[yy][ HH:MM[:SS]] window; `before` is exclusive. */
const scanScope = z.object({
  channels: z.array(z.string().min(1).max(128)).max(50).optional(),
  after: z.string().max(32).optional(),
  before: z.string().max(32).optional(),
});
const scanBody = {
  searchArea: areaName,
  /** At most 5 once duplicates are dropped: the backend's check names the limit. */
  terms: z.array(z.string().max(200)).max(20),
  scope: scanScope.optional(),
  bucket: z.enum(['year', 'month']),
};

// ── cmd+K search for the Claw MCP (/vespaSearch/claw) ──

/** `/vespaSearch/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * The search (searchVespa, shared with the dashboard's GET /vespaSearch and the SDK's GET /search).
   * The query is checked by the backend (the Joi vespaSearchQuerySchema, then the filter checks).
   * The answer has several shapes (flat or grouped hits, a document's chunks, hits within a
   * document, apps, ticket tags), so it is open past `success`. Hits carry stored-encrypted
   * content under their own names (`context`, `title`, `snippet`, chunk `text`): through the
   * transit proxy those are sealed and the answer re-encrypted for it.
   */
  search: {
    method: 'GET',
    path: '',
    query: z.record(z.string(), z.unknown()),
    response: searchAnswerSchema.extend({ success: z.literal(true) }),
  },
  intent: {
    method: 'GET',
    path: '/intent',
    // The messages of the Joi schema it replaces (queryIntentQuerySchema).
    query: z.object({
      q: z
        .string({ error: 'Query parameter "q" is required' })
        .trim()
        .min(1, 'Query parameter "q" cannot be empty')
        .max(500, 'Query cannot exceed 500 characters'),
    }),
    // `data` is null when there is no verdict (feature off, clearly lexical, classifier failed).
    response: z.object({
      success: z.literal(true),
      data: z.object({ mode: z.enum(['lexical', 'ai']), pAI: z.number() }).nullable(),
    }),
  },
  /**
   * The raw Vespa .sd schema definition of `schema` (one of the indexed schemas), as text/plain
   * (vespaSchemaFor, shared with the dashboard's GET /vespaSearch/schema): the agent reads it
   * before building YQL. A config server failure answers its status with a plain-text message.
   */
  schema: {
    method: 'GET',
    path: '/schema',
    query: z.record(z.string(), z.unknown()),
    response: z.never(),
    file: true,
    stream: true,
  },
  /**
   * One structured search over a search area (the spaces-vespa-search tool). The backend builds
   * the YQL with the caller's access and workspace (the run's user on the Claw user door, the
   * agent's bot otherwise) and answers Vespa's hits as they are, with no Postgres refill.
   */
  areaSearch: {
    method: 'POST',
    path: '/areas/search',
    body: z.object({
      searchArea: areaName,
      query: z.string().max(2000).optional(),
      filters: z.record(z.string().max(64), z.record(z.string().max(32), filterValue)).optional(),
      docType: z.string().max(64).optional(),
      groupBy: z.string().max(64).optional(),
      groupOrder: z.enum(['asc', 'desc']).optional(),
      maxGroups: z.number().int().optional(),
      hitsPerGroup: z.number().int().optional(),
      sort: z.object({ by: z.string().max(64), dir: z.enum(['asc', 'desc']).optional() }).optional(),
      hits: z.number().int().min(0).max(100).optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
      rankProfile: z.string().max(64).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      totalCount: z.number().optional(),
      hits: z.array(clawVespaHit),
      groups: z.array(z.object({ value: z.string(), count: z.number(), hits: z.array(clawVespaHit) })).optional(),
      /** Hits past the answer's size budget were left out. */
      truncated: z.boolean().optional(),
      /** The executed YQL; its values are bound parameters, not shown. */
      yql: z.string(),
    }),
  },
  /** Per-term match counts over time buckets, plus the scope's totals (the spaces-corpus-scan tool). */
  corpusScan: {
    method: 'POST',
    path: '/areas/corpus-scan',
    body: z.object(scanBody),
    response: z.object({
      success: z.literal(true),
      area: z.string(),
      bucket: z.enum(['year', 'month']),
      /** The window applied: a month scan with no `after` is bounded to the last two years. */
      scope: scanScope.pick({ after: true, before: true }),
      autoBounded: z.boolean(),
      terms: z.array(termCounts),
      totals: z.array(countBucket),
      yql: z.object({ term: z.string(), totals: z.string() }),
    }),
  },
  /** Per-term counts, then the earliest hits of each non-empty (term, bucket) cell (the spaces-evidence-pack tool). */
  evidencePack: {
    method: 'POST',
    path: '/areas/evidence-pack',
    body: z.object({ ...scanBody, perBucket: z.number().int().optional() }),
    response: z.object({
      success: z.literal(true),
      area: z.string(),
      timestampField: z.string(),
      perBucket: z.number(),
      terms: z.array(termCounts),
      fetches: z.array(z.object({ index: z.number(), bucket: z.number(), hits: z.array(clawVespaHit) })),
      /** Cells left out past the fetch cap: the oldest buckets. */
      skipped: z.array(z.object({ index: z.number(), bucket: z.number() })),
      truncated: z.boolean().optional(),
      yql: z.object({ census: z.string(), fetch: z.string() }),
    }),
  },
  /** A workspace member's Vespa activity profile (the spaces-user-activity-context tool); null when there is none. */
  activityProfile: {
    method: 'GET',
    path: '/activity-profile',
    query: z.object({ userId: z.string().trim().min(1).max(128) }),
    response: z.object({
      success: z.literal(true),
      profile: z
        .object({
          name: z.string().optional(),
          email: z.string().optional(),
          channelWeights: z.record(z.string(), z.number()),
          userWeights: z.record(z.string(), z.number()),
          channelTimestamps: z.record(z.string(), z.number()),
          userTimestamps: z.record(z.string(), z.number()),
          personalizationLastUpdated: z.number().optional(),
        })
        .nullable(),
    }),
  },
});
