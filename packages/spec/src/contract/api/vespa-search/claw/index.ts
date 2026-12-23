import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { searchAnswerSchema } from '../hits.js';

// ── Claw's Vespa tools (/vespaSearch/claw/areas/..., /activity-profile) ──

const text = z.union([z.string(), z.array(z.string())]);

/**
 * Why an item or a batch was not built. A fixed list, not the agent's own words: they could tell what a
 * page is about, and the reason is stored and shown on the card readable (@xyne/brain-core BUILD_FAILURES).
 */
const brainFailureReason = z.enum(['empty', 'unreadable', 'pages-refused', 'out-of-time', 'other']);

/**
 * Row fields reach the backend readable, so each takes only its fixed shape: a date, a state or a key, never a name or
 * free text (@xyne/brain-core leaves anything else out before it is sent). Pages and people are sealed fields of their own
 * (`slug`, `partOf`, `people`, `owner` …): the backend matches them by a keyed digest it can't make itself.
 */
const dayOrEmpty = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);
const sourceId = z.string().regex(/^s_[0-9a-f]{12}$/);
const sourceIdOrEmpty = z.string().regex(/^(s_[0-9a-f]{12})?$/);
/**
 * Brain pages a request names: a slug or an id (`p_…`) per line. Always sealed, as a slug can name a person or a deal. The
 * backend gets the `brainRefs` fact: each slug hashed under a key only the transformer has, each id as it is.
 */
const pageRefs = unreadableString();
const refsFact = { brainRefs: derive.brainRefs };

/** Every kind of thing and event page (@xyne/brain-core THING_KINDS and EVENT_KINDS). */
const pageKind = z.enum([
  'product', 'project', 'track', 'component', 'ticket', 'document', 'concept', 'tool', 'team', 'customer', 'meeting-series', 'person',
  'decision', 'meeting', 'incident', 'release', 'change', 'status', 'milestone', 'restructure',
]);

/**
 * A brain page's row fields, as @xyne/brain-core `pageFieldsOf` reads them from the page. The list limits are
 * its ROW_LIMITS, which an extracted file is held to as well (the transformer's packExtract).
 */
const brainPageRowFields = z.object({
  kind: pageKind,
  date: dayOrEmpty,
  sourceIds: z.array(sourceId).max(2000),
  state: z.enum(['', 'not-started', 'in-progress', 'blocked', 'in-review', 'done', 'dropped']),
  updatedAt: dayOrEmpty,
});
const when = z.union([z.number(), z.string()]);

/**
 * A brain file's whole text, as base64: a sealed value holding a file's bytes that way is what the encryption service
 * makes a stored file of (seal-chunks' `sourceValue`), as for a desk email's inline images.
 */
const brainFileText = unreadableString();

/** A brain task's row fields, as @xyne/brain-core `taskFieldsOf` reads them from the task. */
const brainTaskRowFields = z.object({
  due: dayOrEmpty,
  state: z.enum(['requested', 'committed', 'done', 'dropped', 'moved-to-ticket']),
  createdFrom: sourceIdOrEmpty,
  updatedAt: dayOrEmpty,
  firstDate: dayOrEmpty,
  firstSourceId: sourceIdOrEmpty,
  lastDate: dayOrEmpty,
  sourceIds: z.array(sourceId).max(2000),
});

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

/** Text searched for, `min` to `max` characters when readable; sealed, its ciphertext (up to 3 bytes a character, in base64). */
const searchWords = (max: number, min = 0) =>
  unreadableString(
    z
      .string()
      .trim()
      .min(min)
      .max(max * 6 + 100)
      .refine((value) => value.startsWith('ENC:') || value.length <= max, `at most ${max} characters`),
  );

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

// ── The second brain for Claw (/vespaSearch/claw/brain/...) ──

/**
 * A brain document's fields as Vespa holds them; the backend drops every other field. Behind the
 * encryption gateway the text fields (title, body, chunks, ...) are workspace-key ciphertext, which
 * the answer step re-encrypts for Claw; `links` is then one ciphertext of the page's JSON link map.
 */
const brainText = z.union([z.string(), z.array(z.string())]);
/** Which brains to read: the caller's calls, the channel wiki, or both (`all`, the default). */
const brainScope = z.enum(['all', 'calls', 'channels']);
/**
 * Where a file of the caller's own Brain sits in the Knowledge Base (review R-4): a page's or a source's
 * collection item, for a `collection-item` citation or a link that opens it. `url` is the KB file
 * viewer's path (`/<workspaceId>/knowledge-base/_/<ownerUserId>/<brainRootId>/<folderId>/<itemId>`) of
 * the file's latest version, with `?version=<n>` when the cited version is older. Plain ids, no text
 * but the file's name.
 */
export const brainFileLink = z.object({
  collectionItemId: z.string(),
  /** The Brain root collection. */
  collectionId: z.string(),
  folderId: z.string(),
  fileId: z.string(),
  versionNumber: z.number(),
  isLatestVersion: z.boolean(),
  fileName: z.string(),
  url: z.string(),
});
const brainPageFields = {
  docId: z.string(), slug: z.string(), title: z.string(), aliases: z.array(z.string()), pageType: z.string(),
  kind: z.string(), date: z.number(), state: z.string(), folderIds: z.array(z.string()), oneLiner: z.string(),
  status: z.string(), path: z.string(), updatedAt: z.number(),
  /** The page's file, when it is a page of the caller's own Brain (not the channel wiki). */
  kb: brainFileLink,
};
/** A page as a search lists it (the `lean` summary). */
export const brainPageHit = z.object({ relevance: z.number(), ...brainPageFields }).partial();
/**
 * A page in full: its body, and everything it refers to. The references are docIds:
 * `links` (number -> docId, the pages its text links to), `partOf` (a track's project),
 * `affects` / `causedBy` / `supersedes` / `participants` (an event's things, causes, replaced
 * events and people). `sources` are the source spans its facts cite. `channelId` is set on a
 * channel wiki page.
 */
export const brainPage = z
  .object({
    ...brainPageFields,
    body: z.string(),
    /** The generated sections (Timeline, Logbook, Tracks …), built when the page is opened: shown after `body`. */
    generated: unreadableString(),
    /** Set when they could not be built: they are missing, not empty. */
    generatedFailed: z.literal(true),
    links: z.union([z.string(), z.record(z.string(), z.string())]),
    sources: z.array(z.object({ sourceId: z.string(), span: z.string() }).partial()),
    partOf: z.string(),
    affects: brainText,
    causedBy: brainText,
    supersedes: brainText,
    participants: brainText,
    identifiers: brainText,
    channelId: z.string(),
  })
  .partial();
/** A page that refers to another, or is referred to: enough to name it. */
const brainPageRef = z.object({ docId: z.string(), title: z.string(), pageType: z.string(), kind: z.string(), date: z.number() }).partial();
/**
 * A page with the pages that link to it (at most 8, or 100 with `full`), and how many do.
 * `sourceLinks`: the files of the sources its footnotes cite, by sourceId (own Brain only).
 */
const brainPageRead = z.object({
  page: brainPage,
  linkedFrom: z.array(brainPageRef),
  linkedFromTotal: z.number(),
  sourceLinks: z.record(z.string(), brainFileLink).optional(),
});
/** One chunk of a source: its text (a two-line header, then lines `L<a>-<b>` of the source) and that span. */
const brainChunk = z.object({ text: z.string(), span: z.string() });
const brainSourceFields = {
  sourceId: z.string(), title: z.string(), synopsis: z.string(), origin: z.string(), url: z.string(),
  folderIds: z.array(z.string()), ingestedAt: z.number(), channelId: z.string(),
  /** The source's file, when it is a source of the caller's own Brain. */
  kb: brainFileLink,
};
const brainDocId = z.string().trim().min(1).max(200);

// ── The knowledge base for Claw (/vespaSearch/claw/kb/...) ──

/** A KB file's Vespa docId (its collection item's fileId), or a collection's id. */
const kbId = z.string().trim().min(1).max(200);
/**
 * One chunk of a KB file: its index in the file and its text, which the backend carries but does
 * not read: workspace-key ciphertext behind the encryption gateway, re-encrypted for Claw. `pages`
 * and `labels` come from the file's chunk map, which the gateway hashes, so behind it they are absent.
 */
const kbChunk = z.object({
  index: z.number().int(),
  text: unreadableString(),
  pages: z.array(z.number().int()).optional(),
  labels: z.array(z.string()).optional(),
});
/** A kb-search hit's chunk: `index` is missing when its place in the file could not be told. */
const kbSearchChunk = kbChunk.pick({ text: true }).extend({ index: z.number().int().optional() });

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
  /**
   * The second brain (the spaces-brain-* tools): the caller's own brain, found with a hybrid search
   * (`keywords` matched word for word, `meaning` matched by its embedding). The backend adds the
   * caller's workspace, org and access to every query; nothing here can name another owner.
   * Off (ENABLE_BRAIN_SEARCH=false) every brain route answers 404.
   */
  brainSearch: {
    method: 'POST',
    path: '/brain/search',
    body: z.object({
      /**
       * The words searched for: Claw's data plane seals them, and only the Vespa gateway opens them. May be empty when `kind`,
       * `after`/`before` or `participant` is given: the filters alone select.
       */
      keywords: searchWords(500),
      /** One sentence of what is wanted, embedded for the vector half; the keywords when absent. Sealed as they are. */
      meaning: searchWords(2000).optional(),
      /** A folder's docId or path: only pages and sources in it or its subfolders. */
      folder: z.string().trim().min(1).max(500).optional(),
      /** Exact search ("grep"): only results containing `keywords` as an exact phrase; no search by meaning. */
      exact: z.boolean().optional(),
      /** Page kinds to keep, e.g. ["decision"], ["meeting"], ["decision","meeting"]. */
      kind: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
      /** Events on or after this date, YYYY-MM-DD (UTC). */
      after: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      /** Events before this date, exclusive, YYYY-MM-DD (UTC). */
      before: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      /** A person's name as written in events, in lower case: only events they took part in. Sealed as the words are. */
      participant: searchWords(200, 1).optional(),
      /** "relevance" (default) or "newest" (by event date). */
      order: z.enum(['relevance', 'newest']).optional(),
      limit: z.number().int().min(1).max(20).optional(),
      offset: z.number().int().min(0).max(200).optional(),
      /** How many of the top pages to answer in full too (default 3; overview kinds are never opened). */
      open: z.number().int().min(0).max(5).optional(),
      /** Page docIds the caller already has: listed, never opened again. */
      seen: z.array(brainDocId).max(100).optional(),
      scope: brainScope.optional(),
    }),
    sourceToDerived: { keywords: {}, meaning: {}, participant: {} },
    response: z.object({
      success: z.literal(true),
      /** The folder searched, by docId; null for the whole brain. */
      folderId: z.string().nullable(),
      totalCount: z.number(),
      pages: z.array(brainPageHit),
      /** The best sources (first page only), each with its best chunks. */
      sources: z.array(z.object({ relevance: z.number(), ...brainSourceFields, chunks: z.array(brainChunk) }).partial()),
      /** The top pages, opened (see `open`). */
      opened: z.array(brainPageRead),
    }),
  },
  /** One page in full, by docId, with the pages that link to it (8, or 100 with `full`). */
  // POST: a docId can be a page's name, and addresses are logged.
  brainPage: {
    method: 'POST',
    path: '/brain/page/read',
    body: z.object({
      /** The page by id; a channel's wiki page by its slug, which is its id. */
      docId: brainDocId.optional(),
      /** Or a page of the caller's own Brain by its slug. */
      name: pageRefs.optional(),
      full: z.boolean().optional(),
      scope: brainScope.optional(),
    }),
    sourceToDerived: { name: refsFact },
    response: z.object({ success: z.literal(true) }).extend(brainPageRead.shape),
  },
  /**
   * The titles of pages by docId or slug (at most 100): the pages a page refers to, which only the
   * client can read (the references are encrypted). Unknown or unreadable ids are left out.
   */
  brainTitles: {
    method: 'POST',
    path: '/brain/titles',
    body: z.object({ docIds: z.array(brainDocId).min(1).max(100), scope: brainScope.optional() }),
    response: z.object({ success: z.literal(true), pages: z.array(brainPageRef) }),
  },
  /** The chunks of one raw source that cover lines `from`..`to` (at most 400 lines; the client numbers them). */
  brainSource: {
    method: 'GET',
    path: '/brain/source',
    query: z.object({
      sourceId: brainDocId,
      from: z.coerce.number().int().min(1).optional(),
      to: z.coerce.number().int().min(1).optional(),
      scope: brainScope.optional(),
    }),
    response: z.object({
      success: z.literal(true),
      source: z.object(brainSourceFields).partial(),
      chunks: z.array(brainChunk),
      from: z.number(),
      to: z.number(),
      /** The source's last line. */
      total: z.number(),
    }),
  },
  // ── Building the brain (brain-ingest-flow.md): the person's own Brain only, through the Claw user door ──

  /**
   * Start a build: claims every pending (and failed) inbox item for this run. `busy` when another build
   * of this brain is running (one build per brain).
   */
  brainBuildClaim: {
    method: 'POST',
    path: '/brain/build/claim',
    body: z.object({}),
    // One shape, not a union by `busy`: the backend finds an answer's sealed fields (the slugs) only in objects and
    // lists. All but `busy` are missing when it is true.
    response: z.object({
      success: z.literal(true),
      busy: z.boolean(),
      runId: z.string().optional(),
      items: z
        .array(
          z.object({
            id: z.string(),
            kind: z.enum(['file', 'call']),
            sourceId: z.string().nullable(),
            callId: z.string().nullable(),
          }),
        )
        .optional(),
      /** Whose brain this is (their tasks and decisions are written under this name); absent when unknown. */
      ownerName: z.string().optional(),
      /** Today, YYYY-MM-DD (UTC). */
      today: z.string().optional(),
      /** The products, projects and tracks that exist, for partOf: each by its page id, its slug sealed. `partOf` is a page id. */
      containers: z.array(z.object({ page: z.string(), slug: unreadableString().nullable(), kind: z.string(), partOf: z.string().nullable() })).optional(),
    }),
  },
  /** End a build: its items done, or failed (they go back to the next Build all). */
  brainBuildFinish: {
    method: 'POST',
    path: '/brain/build/finish',
    body: z.object({ runId: z.string().min(1).max(100), ok: z.boolean(), reason: brainFailureReason.optional() }),
    // `waiting`: items not built yet; the person's next Build all builds them (one batch per run).
    response: z.object({ success: z.literal(true), waiting: z.number().int().min(0) }),
  },
  /**
   * The build's check step: how the caller's brain pages point at each other (links, footnote
   * sources, affects / causedBy / supersedes, partOf). Checks `pages` only, or every page. Problems name pages by id;
   * `names` has the sealed slug of each id in them that is a page.
   */
  brainPagesCheck: {
    method: 'POST',
    path: '/brain/pages/check',
    body: z.object({ pages: pageRefs.optional() }),
    sourceToDerived: { pages: refsFact },
    response: z.object({
      success: z.literal(true),
      problems: z.array(z.object({ page: z.string(), problems: z.array(z.string()) })),
      names: z.array(z.object({ page: z.string(), slug: unreadableString().nullable() })),
    }),
  },
  /** The caller's tasks (open ones unless `state` is given), best match for `text` first, each with its whole file. */
  brainTaskSearch: {
    method: 'POST',
    path: '/brain/tasks/search',
    body: z.object({
      /** One task by id, whatever its state. */
      taskId: z.string().regex(/^t_[0-9a-f]{12}$/).optional(),
      /** What the task says, and the names on it in lower case: sealed, as a search's words are. */
      text: searchWords(500).optional(),
      owner: searchWords(200, 1).optional(),
      for: searchWords(200, 1).optional(),
      /** The page the task belongs to. */
      track: pageRefs.optional(),
      state: z.enum(['requested', 'committed', 'done', 'dropped', 'moved-to-ticket']).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    sourceToDerived: { text: {}, owner: {}, for: {}, track: refsFact },
    response: z.object({ success: z.literal(true), tasks: z.array(z.record(z.string(), z.unknown())) }),
  },
  /** One task file, written into Brain/tasks/<taskId>.md. `file` arrives sealed and is stored without being read. */
  brainTaskWrite: {
    method: 'POST',
    path: '/brain/task',
    body: z.object({
      taskId: z.string().regex(/^t_[0-9a-f]{12}$/),
      file: brainFileText,
      // The task's index row, as brainPageWrite's.
      taskText: unreadableString(),
      /** The key of the ticket it moved to; empty for none. */
      ticket: unreadableString(),
      /** Who does it, and who it is for; empty for no one. Stored sealed, matched by digest. */
      owner: unreadableString(),
      for: unreadableString(),
      /** The page the task belongs to; empty for none. */
      track: pageRefs,
      fields: brainTaskRowFields,
      baseVersion: z.number().int().min(1).optional(),
    }),
    // Nothing is derived from the text: it is stored as a file without being read.
    sourceToDerived: { file: {}, taskText: {}, ticket: {}, owner: { nameDigests: derive.nameDigests }, for: { nameDigests: derive.nameDigests }, track: refsFact },
    response: z.object({ success: z.literal(true), taskId: z.string(), version: z.number() }),
  },
  /** The id a new task gets, from its source's id (the first line of `task`) and its text: the same task again gets the same id. */
  brainTaskId: {
    method: 'POST',
    path: '/brain/tasks/id',
    body: z.object({ task: unreadableString() }),
    sourceToDerived: { task: { brainTaskDigest: derive.brainTaskDigest } },
    response: z.object({ success: z.literal(true), taskId: z.string() }),
  },
  /** The current version of each of these tasks that exists. */
  brainTaskVersions: {
    method: 'POST',
    path: '/brain/tasks/versions',
    body: z.object({ taskIds: z.array(z.string().regex(/^t_[0-9a-f]{12}$/)).min(1).max(50) }),
    response: z.object({ success: z.literal(true), tasks: z.array(z.object({ taskId: z.string(), version: z.number() })) }),
  },
  /** One item of the running batch is built (ok) or failed, so the person's card shows progress. */
  brainBuildItem: {
    method: 'POST',
    path: '/brain/build/item',
    body: z.object({
      runId: z.string().min(1).max(100),
      itemId: z.string().min(1).max(100),
      ok: z.boolean(),
      reason: brainFailureReason.optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
  /**
   * A call's source text, written into Brain/sources/calls. `file` arrives sealed and is stored
   * without the backend opening it. The caller must have been in the call.
   */
  brainCallSource: {
    method: 'POST',
    path: '/brain/source/call',
    body: z.object({
      callId: z.string().min(1).max(100),
      /** `<date> call-<code>.md` (@xyne/brain-core callSourceFileName): stored readable, so nothing else passes. */
      fileName: z.string().regex(/^\d{4}-\d{2}-\d{2} call-[0-9a-f]{8}\.md$/),
      file: brainFileText,
    }),
    // Nothing is derived from the text: it is stored as a file without being read.
    sourceToDerived: { file: {} },
    response: z.object({ success: z.literal(true), sourceId: z.string(), fileId: z.string(), created: z.boolean() }),
  },
  /**
   * A note Ask AI saved from a chat (the person approved it), written into Brain/sources/chats. It waits
   * for the person's next Build all like an upload. `markdown` arrives sealed and is stored without the
   * backend opening it; the file name holds only the date and a code (@xyne/brain-core chatNoteFileName).
   */
  brainChatSource: {
    method: 'POST',
    path: '/brain/source/chat',
    body: z.object({
      fileName: z.string().regex(/^\d{4}-\d{2}-\d{2} chat-[0-9a-f]{8}\.md$/),
      // As it arrives: workspace ciphertext of at most CHAT_NOTE_MAX_CHARS (20,000) characters of text.
      markdown: unreadableString(z.string().max(150_000)),
    }),
    // Nothing is derived from the text: it is stored as a file without being read.
    sourceToDerived: { markdown: {} },
    response: z.object({ success: z.literal(true), sourceId: z.string(), fileId: z.string(), created: z.boolean() }),
  },
  /**
   * One page, written into Brain/wiki/<type>/<page id>.md: a new file, or a new version of the page's file
   * when `baseVersion` matches its current version (409 when it doesn't). `file` arrives sealed.
   */
  brainPageWrite: {
    method: 'POST',
    path: '/brain/page',
    body: z.object({
      /** The page's slug: stored sealed, and found by its digest. */
      slug: pageRefs,
      type: z.enum(['thing', 'event']),
      file: brainFileText,
      // The page's index row (brain_pages), read from the page by the tool that checked it: the backend
      // can't read the file. The file job writes the same values again from the stored file.
      title: unreadableString(),
      oneLiner: unreadableString(),
      /** An event's participants, or a person's other names, one per line. Only their digests are used. */
      people: unreadableString(),
      /** The one name shown for the page: a track's owner, an event's first participant; empty for none. */
      owner: unreadableString(),
      // The pages it names: the thing it is part of, those it affects, and so on (@xyne/brain-core pageRefsOf).
      partOf: pageRefs,
      affects: pageRefs,
      causedBy: pageRefs,
      supersedes: pageRefs,
      links: pageRefs,
      fields: brainPageRowFields,
      baseVersion: z.number().int().min(1).optional(),
    }),
    sourceToDerived: {
      file: {}, title: {}, oneLiner: {}, people: { nameDigests: derive.nameDigests }, owner: { nameDigests: derive.nameDigests },
      slug: refsFact, partOf: refsFact, affects: refsFact, causedBy: refsFact, supersedes: refsFact, links: refsFact,
    },
    response: z.object({ success: z.literal(true), pageId: z.string(), fileId: z.string(), version: z.number() }),
  },
  /**
   * A page (its slug or docId) or a task (t_…) of the caller's own brain as its file was saved, with its
   * version: what a change starts from (send the version back as `baseVersion`). Never behind, unlike search.
   */
  brainFileRead: {
    method: 'POST',
    path: '/brain/file/read',
    body: z.object({ id: pageRefs }),
    sourceToDerived: { id: refsFact },
    response: z.object({
      success: z.literal(true),
      /** The page's docId (its slug is in the file), or the task's id. */
      id: z.string(),
      type: z.enum(['thing', 'event', 'task']),
      version: z.number(),
      markdown: unreadableString(),
    }),
  },
  /** Which of these pages are in the caller's brain, with each one's current version. `n`: its line in `pages`, from 0. */
  brainPageVersions: {
    method: 'POST',
    path: '/brain/pages/versions',
    body: z.object({ pages: pageRefs }),
    sourceToDerived: { pages: refsFact },
    response: z.object({
      success: z.literal(true),
      pages: z.array(z.object({ n: z.number().int(), type: z.string(), version: z.number() })),
    }),
  },
  /** The caller's brain folders (at most 400), unsorted: their paths are encrypted until Claw opens them. */
  brainFolders: {
    method: 'GET',
    path: '/brain/folders',
    query: z.object({ scope: brainScope.optional() }),
    response: z.object({
      success: z.literal(true),
      folders: z.array(
        z
          .object({
            folderId: z.string(), name: z.string(), path: z.string(), kind: z.string(), parentId: z.string(),
            ancestorIds: z.array(z.string()), createdAt: z.number(),
          })
          .partial(),
      ),
    }),
  },
  /**
   * The knowledge base (the kb-* tools): KB files are `file` documents of subApp `collections`. The
   * backend adds the caller's workspace and access to every query, as for the areas, and answers the
   * chunk text as Vespa holds it, re-encrypted for Claw; it reads none of it.
   *
   * KB files matching `query` (kb-search), each with its best term-matched chunks (at most 3), best first.
   */
  kbSearch: {
    method: 'POST',
    path: '/kb/search',
    body: z.object({
      query: z.string().trim().min(1).max(2000),
      /** Root collections (OR'd). */
      collectionIds: z.array(kbId).max(1000).optional(),
      /** Files by docId (OR'd): a folder's search names every file under it. */
      docIds: z.array(kbId).max(5000).optional(),
      /** The uploader's user id. */
      createdBy: z.string().trim().min(1).max(128).optional(),
      /** Created before, after or on a day: YYYY-MM-DD, dd/mm/yy[yy] or "dd mon yy[yy]" (UTC). */
      before: z.string().trim().min(1).max(32).optional(),
      after: z.string().trim().min(1).max(32).optional(),
      on: z.string().trim().min(1).max(32).optional(),
      /** Created within a time keyword: today, yesterday, this week, last 7 days, last 30 days. */
      range: z.string().trim().min(1).max(64).optional(),
      hits: z.number().int().min(1).max(50).optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      totalCount: z.number().optional(),
      hits: z.array(
        z.object({
          docId: z.string(),
          /** The file's root collection. */
          collectionId: z.string().optional(),
          relevance: z.number(),
          chunks: z.array(kbSearchChunk),
        }),
      ),
    }),
  },
  /** One KB file's chunks that best match `query` (kb-search-within-doc), best first; none when the file does not match. */
  kbDocSearch: {
    method: 'POST',
    path: '/kb/doc-search',
    body: z.object({
      docId: kbId,
      query: z.string().trim().min(1).max(2000),
      limit: z.number().int().min(1).max(30).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      /** How many chunks the file has; missing when the file did not match. */
      totalChunks: z.number().optional(),
      hits: z.array(kbChunk.extend({ score: z.number() })),
    }),
  },
  /** Chunks `start`..`end` of one KB file, in order (kb-get-chunks); 404 when the caller cannot read it. */
  kbChunks: {
    method: 'GET',
    path: '/kb/chunks',
    query: z.object({
      docId: kbId,
      start: z.coerce.number().int().min(0).max(100_000).optional(),
      limit: z.coerce.number().int().min(1).max(30).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      totalChunks: z.number(),
      start: z.number(),
      /** The last chunk index of the window asked for; `start - 1` when the file has no chunks. */
      end: z.number(),
      chunks: z.array(kbChunk),
    }),
  },
});
