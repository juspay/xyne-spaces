import type { Prisma } from '@prisma/client';
import { api, hasText } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { CLAW_USER_PREFIX } from '@/auth/core/logins/clawUser';
import {
  BrainWriteError,
  checkBrainPages,
  newTaskId,
  claimBuild,
  finishBuild,
  finishBuildItem,
  pageVersions,
  taskVersions,
  writeCallSource,
  writeChatSource,
  writePage,
  writeTask,
} from '@/services/brain/brainWrites';
import pLimit from 'p-limit';
import type { z } from 'zod';
import { config } from '@/config/env';
import { ContractError, controller, type SealPath } from '@/framework/api';
import { answerEncryptionOn } from '@/framework/answerEncryption';
import { hasTransitCaller } from '@/middleware/decryptionMiddleware';
import type { TransitCaller } from '@/services/encryption/types';
import { checkSearchFilters } from '@/middleware/validation';
import { AppError } from '@/middleware/errorHandler';
import { cacContextOf } from '@/services/cacConfigService';
import { classifyQueryIntent } from '@/services/queryIntent';
import {
  ClawVespaError,
  PACK_ARRAY_ITEMS,
  activityProfileOf,
  answerShaper,
  bucketCountsOf,
  buildActivityProfile,
  buildAreaSearch,
  buildKbDocSearch,
  buildKbFileRead,
  buildKbSearch,
  buildPackFetch,
  buildScanCount,
  flatHitsOf,
  kbChunksOf,
  kbDocSearchAnswerOf,
  kbSearchAnswerOf,
  planPackFetches,
  profileChannelIds,
  profileShownTo,
  searchAnswerOf,
  validateCorpusScan,
  validateEvidencePack,
  type Principal,
  type VespaRequest,
} from '@/services/vespaSearch/clawVespa';
import { searchVespa, vespaClient } from '@/services/vespaSearch';
import {
  LINKED_FROM_FULL,
  LINKED_FROM_SHOWN,
  TITLES_MAX,
  buildFolderLookup,
  buildFolders,
  buildLinkedFrom,
  buildPageSearch,
  buildPageTitles,
  buildTaskSearch,
  buildPagesByDocId,
  buildSourceRead,
  buildSourceSearch,
  folderIdOf,
  foldersOf,
  hasSearchFilters,
  pageHitsOf,
  pageRefOf,
  pagesToOpen,
  sourceHitsOf,
  sourceReadOf,
  brainsFor,
  type BrainPrincipal,
  type BrainScope,
} from '@/services/vespaSearch/clawBrain';
import { db } from '@/database/client';
import { readBrainFile } from '@/services/brain/brainFileRead';
import { askedPageId, digestsIn } from '@/services/brain/brainPageIds';
import { generatedSectionsOf } from '@/services/brain/brainGenerated';
import {
  brainPageLinks,
  brainSourceLinks,
  type BrainFileLink,
  type BrainOwner,
} from '@/services/vespaSearch/brainLinks';
import { vespaSearchQuerySchema } from '@/validators/vespaSearchValidator';
import { logger } from '@/utils/logger';
import type { UnreadableString } from '@xyne/spec';
import { boxHitText } from '../hitText';
import { vespaSchemaFor } from '@/api/vespa-search/vespa-search.controller';

// ─── cmd+K search for the Claw MCP (/vespaSearch/claw/...) ──────────────────────

/** A bad query, answered as the Joi validator's AppError was (errorHandler's shape). */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, {
    success: false,
    error: `Query validation error: ${issues.map((i) => i.message).join(', ')}`,
    timestamp: new Date().toISOString(),
  });

/**
 * GET /vespaSearch/claw/intent?q=: whether a cmd+K query is a keyword lookup ('lexical') or
 * needs AI ('ai'); `data` is null when there is no verdict.
 */
export const clawQueryIntent = controller(api.vespaSearch.claw.intent, { invalidRequest }, async ({ query, user, headers }) => {
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  if (!user.workspaceId) throw new ContractError(403, { success: false, error: 'Forbidden: workspace context required' });
  const intent = await classifyQueryIntent(query.q, {
    userId: user.id,
    workspaceId: user.workspaceId,
    cac: cacContextOf(user, headers),
  });
  return { success: true as const, data: intent };
});

/** An AppError (or any refusal the old middlewares passed to next()), answered in errorHandler's shape. */
function appErrorAnswer(error: AppError): ContractError {
  return new ContractError(error.statusCode, { success: false, error: error.message, timestamp: new Date().toISOString() });
}

/** The hit fields that carry stored-encrypted content (message, ticket, canvas, file text) under their own names. */
const hitText = (prefix: readonly string[]): SealPath[] => [
  [...prefix, 'title'],
  [...prefix, 'subtitle'],
  [...prefix, 'context'],
  [...prefix, 'chunks', '[]', 'text'],
];

/** Every place an answer of the search can hold hit text: flat, grouped, apps, a document's chunks, hits within it. */
const SEARCH_SEAL: SealPath[] = [
  ...hitText(['data', 'results', '[]']),
  ...hitText(['data', 'groups', '[]', 'results', '[]']),
  ...hitText(['results', '[]']),
  ['data', 'title'],
  ['data', 'chunks', '[]', 'text'],
  ['data', 'hits', '[]', 'snippet'],
];

/**
 * GET /vespaSearch/claw: the search, with the same checks in the same order as the dashboard's
 * GET /vespaSearch (the Joi query schema, the filter checks, then searchVespa). Through the
 * transit proxy the hit text is sealed and the answer re-encrypted for it.
 */
export const clawSearch = controller(api.vespaSearch.claw.search, { encryptAnswer: { seal: SEARCH_SEAL } }, async ({ query, user, headers }) => {
  const { error, value } = vespaSearchQuerySchema.validate(query, { stripUnknown: true, convert: true });
  if (error) {
    throw appErrorAnswer(new AppError(`Query validation error: ${error.details.map((detail) => detail.message).join(', ')}`, 400));
  }
  const filters = await checkSearchFilters(value);
  if (filters.kind === 'answer') return boxHitText(filters.body) as z.output<typeof api.vespaSearch.claw.search.response>;
  if (filters.kind === 'error') {
    if (filters.error instanceof AppError) throw appErrorAnswer(filters.error);
    throw filters.error;
  }
  const userAgent = headers['user-agent'];
  const { status, body } = await searchVespa({
    query: value,
    user,
    userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent) ?? '',
  });
  if (status >= 400) throw new ContractError(status, body);
  // Hit text goes out as the contract marks it (sealed columns opened by the framework).
  return boxHitText(body) as z.output<typeof api.vespaSearch.claw.search.response>;
});

/** GET /vespaSearch/claw/schema?schema=: the raw .sd schema as text/plain (vespaSchemaFor). */
export const clawVespaSchema = controller(api.vespaSearch.claw.schema, async ({ query }, reply) => vespaSchemaFor(query, reply));

// ─── Claw's Vespa tools (/vespaSearch/claw/areas/..., /activity-profile) ─────────
// The YQL is built here from the caller's access (the run's user on the Claw user door, the
// agent's bot otherwise) and answered as Vespa holds it: the framework's answer step re-encrypts
// the workspace-key ciphertext to Claw. Nothing is refilled from Postgres.

const invalidVespaRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: `Invalid request: ${issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')}` });

function principalOf(user: { id?: string; workspaceId?: string } | undefined): Principal {
  if (!user?.id) throw new ContractError(401, { error: 'Unauthorized' });
  if (!user.workspaceId) throw new ContractError(403, { error: 'Forbidden: workspace context required' });
  return { userId: user.id, workspaceId: user.workspaceId };
}

/**
 * The most a Brain request may send. The Claw user door reads a call's body before its login (framework/api.ts), so each route
 * takes no more than it needs: ids and a few names, one page's or task's file, or one chat note. A call's source text can be megabytes: it
 * keeps the default.
 */
const brainAsk = { bodyLimit: '100kb' };
const brainFileWrite = { bodyLimit: '2mb' };
const brainChatNoteWrite = { bodyLimit: '200kb' };

/** Builder refusals answer their status; any other failure is Vespa's. */
async function vespaAnswer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ClawVespaError) {
      throw new ContractError(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    if (error instanceof ContractError) throw error;
    throw new ContractError(502, { error: `Vespa search failed: ${error instanceof Error ? error.message : String(error)}` });
  }
}

/**
 * Runs a Claw route's query. The answer is read as Vespa holds it (no Postgres refill), so the
 * gateway serves it from the encrypted twins (`encryptedSummaries`), which the answer step
 * re-encrypts for Claw. cmd+K's searches never set it, and keep hashed values.
 */
const runVespa = (request: VespaRequest, workspaceId: string) =>
  vespaClient.search<unknown>(request.payload, { encryptedSummaries: true, workspaceId });

/** What the answer may hold, from the deployment and the caller: see AnswerPolicy. */
const policyFor = (source: string, principal: Principal, transitCaller: TransitCaller) => ({
  source,
  encrypted: config.enc.enableDbEncryption,
  // Ciphertext goes out only when the answer step will re-encrypt it for this caller.
  dropSealed: config.enc.enableDbEncryption && !(answerEncryptionOn() && hasTransitCaller(transitCaller)),
  workspaceId: principal.workspaceId,
});

/** policyFor a Brain answer: also whose Brain it is. */
const brainPolicyFor = (source: string, principal: Principal, transitCaller: TransitCaller) => ({ ...policyFor(source, principal, transitCaller), ownerId: principal.userId });

const logShape = (route: string, hits: number, shaper: { foreign: number; truncated: boolean }) =>
  logger.info(`[clawVespa] ${route}`, { hits, foreignDropped: shaper.foreign, truncated: shaper.truncated });

/** POST /vespaSearch/claw/areas/search: one structured search over a search area. */
export const clawAreaSearch = controller(
  api.vespaSearch.claw.areaSearch,
  { rateLimit: 'clawSearch', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const request = buildAreaSearch(body, principal);
      const shaper = answerShaper(policyFor(request.source, principal, transitCaller));
      const answer = searchAnswerOf(await runVespa(request, principal.workspaceId), shaper);
      logShape('areaSearch', answer.hits.length + (answer.groups?.length ?? 0), shaper);
      return { success: true as const, ...answer, ...(shaper.truncated ? { truncated: true } : {}), yql: request.yql };
    }),
);

/** POST /vespaSearch/claw/areas/corpus-scan: per-term counts over time buckets, and the scope's totals. */
export const clawCorpusScan = controller(
  api.vespaSearch.claw.corpusScan,
  { rateLimit: 'clawScan', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const scan = validateCorpusScan(body, { autoBound: true });
      const totals = buildScanCount(scan, principal, null);
      const termRequests = scan.terms.map(({ term }) => buildScanCount(scan, principal, term));
      const limit = pLimit(6);
      const [totalsRaw, ...termRaws] = await Promise.all([totals, ...termRequests].map((r) => limit(() => runVespa(r, principal.workspaceId))));
      logger.info('[clawVespa] corpusScan', { terms: scan.terms.length });
      const { after, before } = scan.scope;
      return {
        success: true as const,
        area: scan.areaName,
        bucket: scan.bucket,
        scope: { ...(after ? { after } : {}), ...(before ? { before } : {}) },
        autoBounded: scan.autoBounded,
        terms: scan.terms.map(({ index }, i) => ({ index, buckets: bucketCountsOf(termRaws[i]) })),
        totals: bucketCountsOf(totalsRaw),
        yql: { term: termRequests[0]!.yql, totals: totals.yql },
      };
    }),
);

/** POST /vespaSearch/claw/areas/evidence-pack: per-term counts, then the earliest hits of each non-empty cell. */
export const clawEvidencePack = controller(
  api.vespaSearch.claw.evidencePack,
  { rateLimit: 'clawScan', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const pack = validateEvidencePack(body);
      const limit = pLimit(6);
      const census = pack.scan.terms.map(({ term }) => buildScanCount(pack.scan, principal, term));
      const censusRaws = await Promise.all(census.map((r) => limit(() => runVespa(r, principal.workspaceId))));
      const terms = pack.scan.terms.map(({ index }, i) => ({
        index,
        buckets: bucketCountsOf(censusRaws[i]).filter((b) => b.count > 0),
      }));
      const { fetchList, skipped } = planPackFetches(terms);
      const termAt = new Map(pack.scan.terms.map((t) => [t.index, t.term]));
      const fetchRequests = fetchList.map((f) => buildPackFetch(pack, principal, termAt.get(f.index)!, f.bucket));
      const fetchRaws = await Promise.all(fetchRequests.map((r) => limit(() => runVespa(r, principal.workspaceId))));
      const shaper = answerShaper(policyFor(pack.scan.area.source, principal, transitCaller));
      const fetches = fetchList.map((f, i) => ({ ...f, hits: flatHitsOf(fetchRaws[i], shaper, PACK_ARRAY_ITEMS) }));
      logShape('evidencePack', fetches.reduce((n, f) => n + f.hits.length, 0), shaper);
      return {
        success: true as const,
        area: pack.scan.areaName,
        timestampField: pack.scan.area.timestampField,
        perBucket: pack.perBucket,
        terms,
        fetches,
        skipped,
        ...(shaper.truncated ? { truncated: true } : {}),
        yql: { census: census[0]!.yql, fetch: fetchRequests[0]?.yql ?? '' },
      };
    }),
);

/**
 * GET /vespaSearch/claw/activity-profile?userId=: a workspace member's activity profile, or null. It names
 * only channels the caller can read, and collaborators only in the caller's own profile.
 */
export const clawActivityProfile = controller(
  api.vespaSearch.claw.activityProfile,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const { encrypted, dropSealed, workspaceId } = policyFor('user', principal, transitCaller);
      const profile = activityProfileOf(await runVespa(buildActivityProfile(query.userId, principal), principal.workspaceId), { encrypted, dropSealed, workspaceId });
      logger.info('[clawVespa] activityProfile', { found: profile !== null });
      if (!profile) return { success: true as const, profile };
      const reader = clawReader(user);
      const channels = await reader.db.channel.findMany({
        where: await reader.scope<Prisma.ChannelWhereInput>('channel', { id: { in: profileChannelIds(profile) } }),
        select: { id: true },
      });
      const readable = new Set(channels.map((c) => c.id));
      return { success: true as const, profile: profileShownTo(profile, readable, query.userId === principal.userId) };
    }),
);

// ─── The knowledge base (/vespaSearch/claw/kb/...) ─────────────────────────────
// The kb-* tools' reads of KB files, on the same terms as the areas: the YQL from the caller's
// access (clawVespa.ts), the chunk text as Vespa holds it, re-encrypted for Claw by the answer step.
// cmd+K's GET /vespaSearch/claw reads hashed values and refills only names from Postgres, which
// has no chunk text.

/**
 * policyFor KB files. The kb-* tools exist to hand over text, so a caller that cannot receive it is
 * refused: answered without it, a match would read as "no match" and a file as empty.
 */
function kbPolicyFor(principal: Principal, transitCaller: TransitCaller) {
  const policy = policyFor('file', principal, transitCaller);
  if (policy.dropSealed) {
    throw new ContractError(403, {
      error: 'Knowledge base text is encrypted and cannot be sent to this caller: it has no transit key, or answer encryption is off.',
      code: 'KB_TEXT_UNAVAILABLE',
    });
  }
  return policy;
}

/** POST /vespaSearch/claw/kb/search: KB files matching a query, each with its best chunks. */
export const clawKbSearch = controller(
  api.vespaSearch.claw.kbSearch,
  { rateLimit: 'clawSearch', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const policy = kbPolicyFor(principal, transitCaller);
      const answer = kbSearchAnswerOf(await runVespa(buildKbSearch(body, principal), principal.workspaceId), policy);
      logger.info('[clawVespa] kbSearch', { hits: answer.hits.length });
      return { success: true as const, ...answer };
    }),
);

/** POST /vespaSearch/claw/kb/doc-search: one KB file's chunks that best match a query. */
export const clawKbDocSearch = controller(
  api.vespaSearch.claw.kbDocSearch,
  { rateLimit: 'clawSearch', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const policy = kbPolicyFor(principal, transitCaller);
      const raw = await runVespa(buildKbDocSearch(body.docId, body.query, principal), principal.workspaceId);
      const answer = kbDocSearchAnswerOf(raw, body.limit ?? 15, policy);
      logger.info('[clawVespa] kbDocSearch', { hits: answer.hits.length });
      return { success: true as const, ...answer };
    }),
);

/** GET /vespaSearch/claw/kb/chunks?docId=&start=&limit=: a run of one KB file's chunks, in order. */
export const clawKbChunks = controller(
  api.vespaSearch.claw.kbChunks,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const policy = kbPolicyFor(principal, transitCaller);
      const range = { start: query.start ?? 0, limit: query.limit ?? 15 };
      const read = kbChunksOf(await runVespa(buildKbFileRead(query.docId, principal), principal.workspaceId), range, policy);
      if (!read) throw new ContractError(404, { error: 'No such file in the knowledge base.' });
      logger.info('[clawVespa] kbChunks', { chunks: read.chunks.length });
      return { success: true as const, ...read };
    }),
);

// ─── The second brain (/vespaSearch/claw/brain/...) ────────────────────────────
// The caller's brains (their calls, and the channel wiki), for the spaces-brain-* tools. Same shape as the area routes above: the YQL
// comes from the caller's access (clawBrain.ts), and the brain's `_enc` twins go out as Vespa holds
// them, re-encrypted for Claw by the answer step.

/** The caller with the org of their workspace (brain documents carry both) and the brains `scope` reads. */
async function brainPrincipalOf(user: { id?: string; workspaceId?: string } | undefined, scope: BrainScope | undefined): Promise<BrainPrincipal> {
  if (!config.vespa.brainSearchEnabled) throw new ContractError(404, { error: 'Not found' });
  const principal = principalOf(user);
  const workspace = await db.workspace.findUnique({ where: { id: principal.workspaceId }, select: { orgId: true } });
  if (!workspace?.orgId) throw new ContractError(403, { error: 'Forbidden: organization context required' });
  return { ...principal, orgId: workspace.orgId, brains: brainsFor(scope) };
}

// ─── Where brain hits sit in the Knowledge Base (review R-4) ─────────────────
// Every page and source of the caller's own Brain (scope `calls`) is a KB file. The answers carry its
// KB location (`kb`), so the brain tools can cite it as a `collection-item` that opens the file. Channel
// wiki hits have none. A failed lookup only leaves the links out.

type Hit = Record<string, unknown>;
type Links = Map<string, BrainFileLink>;

const stringOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** The source ids a full page's footnotes cite (`sources` is plain: { sourceId, span }). */
function citedSourceIds(page: Hit): string[] {
  const sources = Array.isArray(page['sources']) ? (page['sources'] as unknown[]) : [];
  return sources.map((s) => stringOf((s as Hit | null)?.['sourceId'])).filter((id): id is string => id !== undefined);
}

/** The KB locations of these pages (by docId) and sources (by sourceId) of the caller's own Brain. */
async function brainLinksFor(principal: BrainPrincipal, pageDocIds: string[], sourceIds: string[]): Promise<{ pages: Links; sources: Links }> {
  const none = { pages: new Map(), sources: new Map() };
  if (!principal.brains.includes('calls')) return none;
  const owner: BrainOwner = { userId: principal.userId, workspaceId: principal.workspaceId };
  try {
    const [pages, sources] = await Promise.all([brainPageLinks(owner, pageDocIds), brainSourceLinks(owner, sourceIds)]);
    return { pages, sources };
  } catch (error) {
    logger.warn('[clawBrain] could not resolve the KB links of brain hits', { error: error instanceof Error ? error.message : String(error) });
    return none;
  }
}

/** `hit` with its KB location as `kb`, when it has one. */
function withKb<T extends Hit>(hit: T, links: Links, key: string): T {
  const id = stringOf(hit[key]);
  const kb = id ? links.get(id) : undefined;
  return kb ? { ...hit, kb } : hit;
}

/** A page read with the KB location of the page and of each source its footnotes cite (`sourceLinks`). */
function readWithLinks<T extends { page: Hit }>(read: T, links: { pages: Links; sources: Links }): T & { sourceLinks: Record<string, BrainFileLink> } {
  const sourceLinks: Record<string, BrainFileLink> = {};
  for (const id of citedSourceIds(read.page)) {
    const kb = links.sources.get(id);
    if (kb) sourceLinks[id] = kb;
  }
  return { ...read, page: withKb(read.page, links.pages, 'docId'), sourceLinks };
}

/** The ids to look a page up by: as asked (a channel wiki page has its slug in the index), and for a digest, the page's id in the caller's own Brain (brainPageIds.ts). */
function lookupIds(principal: BrainPrincipal, asked: string): string[] {
  const own = principal.brains.includes('calls') ? askedPageId(principal.userId, asked) : null;
  return [...new Set([asked, ...(own ? [own] : [])])];
}

/** A page with the docIds of the pages linking to it. */
async function brainPageRead(docId: string, principal: BrainPrincipal, policy: ReturnType<typeof brainPolicyFor>, full: boolean) {
  const [pageRaw, linkedRaw] = await Promise.all([
    runVespa(buildPagesByDocId(lookupIds(principal, docId), principal), principal.workspaceId),
    runVespa(buildLinkedFrom(docId, principal, full ? LINKED_FROM_FULL : LINKED_FROM_SHOWN), principal.workspaceId),
  ]);
  const page = pageHitsOf(pageRaw, policy, true).pages[0];
  if (!page) return null;
  // Read by slug: what links to it is found by its docId (links hold docIds).
  const found = typeof page['docId'] === 'string' ? page['docId'] : docId;
  const linkedAnswer = found === docId ? linkedRaw : await runVespa(buildLinkedFrom(found, principal, full ? LINKED_FROM_FULL : LINKED_FROM_SHOWN), principal.workspaceId);
  const linked = pageHitsOf(linkedAnswer, policy);
  return {
    page,
    // Each linking page by docId, title, type and date, so the agent can tell which to read.
    linkedFrom: linked.pages.filter((p) => typeof p['docId'] === 'string' && p['docId'] !== found).map(pageRefOf),
    linkedFromTotal: linked.totalCount,
  };
}

type BrainPageRead = NonNullable<Awaited<ReturnType<typeof brainPageRead>>>;

/**
 * The generated sections (Tracks, Timeline, Open work …) of the opened pages of the caller's own Brain, by
 * docId, built now from the page rows (brainGenerated.ts). Channel wiki pages carry theirs in `body`.
 * `failed`: they could not be built, which the answer says, so a missing Timeline never reads as an empty one.
 */
async function generatedFor(principal: BrainPrincipal, docIds: string[], policy: ReturnType<typeof policyFor>) {
  // A caller that can't receive encrypted text gets none, as with `body`.
  if (!principal.brains.includes('calls') || policy.dropSealed) return { sections: new Map<string, UnreadableString>(), failed: false };
  try {
    return { sections: await generatedSectionsOf({ userId: principal.userId, workspaceId: principal.workspaceId }, docIds), failed: false };
  } catch (error) {
    logger.error('[clawBrain] could not build generated sections', { pages: docIds.length, error: error instanceof Error ? error.message : String(error) });
    return { sections: new Map<string, UnreadableString>(), failed: true };
  }
}

/** A page read with its generated sections, or the note that they could not be built. */
function withGenerated<T extends { page: Hit }>(read: T, generated: Awaited<ReturnType<typeof generatedFor>>): T {
  const sections = generated.sections.get(stringOf(read.page['docId']) ?? '');
  if (sections) return { ...read, page: { ...read.page, generated: sections } };
  // A channel wiki page is not in the caller's own Brain: nothing is missing from it.
  return generated.failed && !stringOf(read.page['channelId']) ? { ...read, page: { ...read.page, generatedFailed: true } } : read;
}

/** POST /vespaSearch/claw/brain/search: pages (and on the first page sources), the top pages opened. */
export const clawBrainSearch = controller(
  api.vespaSearch.claw.brainSearch,
  { ...brainAsk, rateLimit: 'brainRead', invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      if (!hasText(body.keywords) && !hasSearchFilters(body)) {
        throw new ContractError(400, { error: 'Give keywords, or a filter (kind, after, before or participant).' });
      }
      const principal = await brainPrincipalOf(user, body.scope);
      const policy = brainPolicyFor('brain_page', principal, transitCaller);
      let folderId: string | null = null;
      if (body.folder) {
        folderId = folderIdOf(await runVespa(buildFolderLookup(body.folder, principal), principal.workspaceId));
        if (!folderId) throw new ContractError(404, { error: 'No such folder in your brain. List them with spaces-brain-folders.' });
      }
      const offset = body.offset ?? 0;
      const [pagesRaw, sourcesRaw] = await Promise.all([
        runVespa(buildPageSearch(body, principal, folderId), principal.workspaceId),
        offset === 0 ? runVespa(buildSourceSearch(body, principal, folderId), principal.workspaceId) : Promise.resolve(null),
      ]);
      const { totalCount, pages } = pageHitsOf(pagesRaw, policy);
      const sources = sourcesRaw ? sourceHitsOf(sourcesRaw, { ...policy, source: 'brain_source' }) : [];
      const toOpen = pagesToOpen(pages as Array<{ docId?: string; kind?: string }>, body.open, body.seen);
      const limit = pLimit(4);
      const [reads, generated] = await Promise.all([
        Promise.all(toOpen.map((d) => limit(() => brainPageRead(d, principal, policy, false)))),
        generatedFor(principal, toOpen, policy),
      ]);
      const opened = reads.filter((r): r is BrainPageRead => r !== null).map((r) => withGenerated(r, generated));
      const links = await brainLinksFor(
        principal,
        [...pages, ...opened.map((o) => o.page)].map((p) => stringOf(p['docId'])).filter((id): id is string => id !== undefined),
        [...sources.map((s) => stringOf(s['sourceId'])).filter((id): id is string => id !== undefined), ...opened.flatMap((o) => citedSourceIds(o.page))],
      );
      logger.info('[clawBrain] search', { pages: pages.length, sources: sources.length, opened: opened.length, folder: folderId !== null, linked: links.pages.size + links.sources.size });
      return {
        success: true as const,
        folderId,
        totalCount,
        pages: pages.map((p) => withKb(p, links.pages, 'docId')),
        sources: sources.map((s) => withKb(s, links.sources, 'sourceId')),
        opened: opened.map((o) => readWithLinks(o, links)),
      };
    }),
);

/** POST /vespaSearch/claw/brain/page/read: one page in full, with what links to it. */
export const clawBrainPage = controller(
  api.vespaSearch.claw.brainPage,
  { ...brainAsk, rateLimit: 'brainRead', invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller, derived }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, body.scope);
      const policy = brainPolicyFor('brain_page', principal, transitCaller);
      const asked = body.docId ?? askedPageId(principal.userId, derived?.fields.name?.brainRefs?.[0] ?? '');
      if (!asked) throw new ContractError(400, { error: 'Give a docId or a name.' });
      const read = await brainPageRead(asked, principal, policy, body.full === true);
      if (!read) throw new ContractError(404, { error: 'No such page in your brain.' });
      const docId = stringOf(read.page['docId']);
      const [links, generated] = await Promise.all([
        brainLinksFor(principal, docId ? [docId] : [], citedSourceIds(read.page)),
        generatedFor(principal, docId ? [docId] : [], policy),
      ]);
      return { success: true as const, ...readWithLinks(withGenerated(read, generated), links) };
    }),
);

/**
 * POST /vespaSearch/claw/brain/titles: the titles of pages by docId or slug. The pages a page refers
 * to (its links, partOf, affects …) are encrypted in its answer, so the tool reads them first and
 * names them with this.
 */
export const clawBrainTitles = controller(
  api.vespaSearch.claw.brainTitles,
  { ...brainAsk, rateLimit: 'brainRead', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, body.scope);
      const docIds = [...new Set(body.docIds.flatMap((id) => lookupIds(principal, id)))].slice(0, TITLES_MAX * 2);
      const { pages } = pageHitsOf(await runVespa(buildPageTitles(docIds, principal), principal.workspaceId), brainPolicyFor('brain_page', principal, transitCaller));
      return { success: true as const, pages: pages.map(pageRefOf) };
    }),
);

/** GET /vespaSearch/claw/brain/source?sourceId=&from=&to=: the chunks covering those lines of one raw source. */
export const clawBrainSource = controller(
  api.vespaSearch.claw.brainSource,
  { ...brainAsk, rateLimit: 'brainRead', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, query.scope);
      const read = sourceReadOf(
        await runVespa(buildSourceRead(query.sourceId, principal), principal.workspaceId),
        { ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}) },
        brainPolicyFor('brain_source', principal, transitCaller),
      );
      if (!read) throw new ContractError(404, { error: 'No such source in your brain.' });
      const links = await brainLinksFor(principal, [], [query.sourceId]);
      return { success: true as const, ...read, source: withKb(read.source, links.sources, 'sourceId') };
    }),
);

/** GET /vespaSearch/claw/brain/folders: the caller's brain folders. */
export const clawBrainFolders = controller(
  api.vespaSearch.claw.brainFolders,
  { ...brainAsk, rateLimit: 'brainRead', encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      // No query string: no query object.
      const principal = await brainPrincipalOf(user, query?.scope);
      const raw = await runVespa(buildFolders(principal), principal.workspaceId);
      return { success: true as const, folders: foldersOf(raw, brainPolicyFor('brain_folder', principal, transitCaller)) };
    }),
);

/**
 * POST /vespaSearch/brain/link { sourceId | page }: where a source or a wiki page of the caller's own
 * Brain sits in the Knowledge Base (the KB viewer's footnote and [[slug]] links, review R-5). Only
 * the caller's Brain is searched, so an id of anyone else's resolves to 404.
 */
export const vespaBrainLink = controller(api.vespaSearch.brainLink, { ...brainAsk, invalidRequest: invalidVespaRequest }, async ({ body, user, derived }) => {
  const { userId, workspaceId } = principalOf(user);
  const owner: BrainOwner = { userId, workspaceId };
  const [page] = derived?.fields.page?.brainRefs ?? [];
  let link: BrainFileLink | undefined;
  if (body.sourceId) link = (await brainSourceLinks(owner, [body.sourceId])).get(body.sourceId);
  else if (page) link = (await brainPageLinks(owner, [page])).get(page);
  else throw new ContractError(400, { error: 'Give a sourceId or a page.' });
  if (!link) throw new ContractError(404, { error: 'Not found in your Brain.' });
  return { success: true as const, link };
});

// ── Building the brain (brain-ingest-flow.md): the Claw user door only, the caller's own Brain only ──

/**
 * The person a brain write is for: only Claw calling as a user, through the user door
 * (`/internal/claw/user/...`, where the envelope names the person). An agent's own call (its app token,
 * even on the Claw lane) is refused: a brain is built only as its owner.
 */
function brainWriterOf(
  ctx: { user: { id?: string; workspaceId?: string } | undefined; transitCaller: TransitCaller; route: { path: string }; app: unknown },
): Principal {
  const { user, transitCaller, route, app } = ctx;
  if (!config.vespa.brainIngestEnabled) throw new ContractError(404, { error: 'Not found' });
  if (!route.path.startsWith(`${CLAW_USER_PREFIX}/`) || app !== undefined || transitCaller.proxyClient?.role !== 'claw') {
    throw new ContractError(403, { error: 'Forbidden: brain writes are made by Claw as the brain\'s owner' });
  }
  return principalOf(user);
}

async function brainWrite<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof BrainWriteError) throw new ContractError(error.status, { error: error.message });
    throw error;
  }
}

/** POST /vespaSearch/claw/brain/build/claim */
export const clawBrainBuildClaim = controller(api.vespaSearch.claw.brainBuildClaim, { ...brainAsk, rateLimit: 'brainBuild', encryptAnswer: true }, async (ctx) => {
  const p = brainWriterOf(ctx);
  return { success: true as const, ...(await claimBuild(p.userId, p.workspaceId)) };
});

/** POST /vespaSearch/claw/brain/build/finish */
export const clawBrainBuildFinish = controller(api.vespaSearch.claw.brainBuildFinish, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const { body } = ctx;
  const p = brainWriterOf(ctx);
  const { waiting } = await finishBuild(p.userId, p.workspaceId, body.runId, body.ok, body.reason);
  return { success: true as const, waiting };
});

/** POST /vespaSearch/claw/brain/tasks/search: the caller's tasks, each with its whole file, for find-task. */
export const clawBrainTaskSearch = controller(
  api.vespaSearch.claw.brainTaskSearch,
  { ...brainAsk, rateLimit: 'brainRead', invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller, derived }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, 'calls');
      const policy = brainPolicyFor('brain_page', principal, transitCaller);
      const [track] = derived?.fields.track?.brainRefs ?? [];
      const trackDocId = track === undefined ? null : askedPageId(principal.userId, track);
      if (track !== undefined && !trackDocId) throw new ContractError(400, { error: 'track names no page' });
      const answer = await runVespa(buildTaskSearch(body, principal, trackDocId), principal.workspaceId);
      const { pages } = pageHitsOf(answer, policy, true);
      return { success: true as const, tasks: pages };
    }),
);

/** POST /vespaSearch/claw/brain/task: one task file (sealed), with the version check. */
export const clawBrainTaskWrite = controller(api.vespaSearch.claw.brainTaskWrite, { ...brainFileWrite, rateLimit: 'brainBuild' }, async (ctx) => {
  const owner = brainWriterOf(ctx);
  const { taskId, file, taskText, ticket, fields, baseVersion } = ctx.body;
  const digests = ctx.derived?.fields;
  return brainWrite(async () => {
    const saved = await writeTask({
      userId: owner.userId,
      workspaceId: owner.workspaceId,
      taskId,
      file,
      taskText,
      ticket,
      owner: { digest: digests?.owner?.nameDigests?.[0] ?? '', name: ctx.body.owner },
      for: { digest: digests?.for?.nameDigests?.[0] ?? '', name: ctx.body.for },
      fields: { ...fields, track: digestsIn(digests?.track?.brainRefs)[0] ?? '' },
      ...(baseVersion !== undefined ? { baseVersion } : {}),
    });
    return { success: true as const, ...saved };
  });
});

/** POST /vespaSearch/claw/brain/tasks/id: the id of a new task. */
export const clawBrainTaskId = controller(api.vespaSearch.claw.brainTaskId, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const owner = brainWriterOf(ctx);
  const digest = ctx.derived?.fields.task?.brainTaskDigest;
  if (!digest) throw new ContractError(400, { error: 'task is a source id, then the task\'s text on the next line' });
  return { success: true as const, taskId: newTaskId(owner.userId, digest) };
});

/** POST /vespaSearch/claw/brain/tasks/versions */
export const clawBrainTaskVersions = controller(api.vespaSearch.claw.brainTaskVersions, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const owner = brainWriterOf(ctx);
  return { success: true as const, tasks: await taskVersions(owner.userId, owner.workspaceId, ctx.body.taskIds) };
});

/** POST /vespaSearch/claw/brain/build/item: one item of the running batch is done or failed. */
export const clawBrainBuildItem = controller(api.vespaSearch.claw.brainBuildItem, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const owner = brainWriterOf(ctx);
  const { runId, itemId, ok, reason } = ctx.body;
  return brainWrite(async () => {
    await finishBuildItem(owner.userId, runId, itemId, ok, reason);
    return { success: true as const };
  });
});

/** POST /vespaSearch/claw/brain/pages/check: the build's check step across the caller's pages. */
export const clawBrainPagesCheck = controller(api.vespaSearch.claw.brainPagesCheck, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const owner = brainWriterOf(ctx);
  const result = await checkBrainPages(owner.userId, owner.workspaceId, ctx.body.pages && (ctx.derived?.fields.pages?.brainRefs ?? []));
  return { success: true as const, ...result };
});

/** POST /vespaSearch/claw/brain/source/call */
export const clawBrainCallSource = controller(api.vespaSearch.claw.brainCallSource, { rateLimit: 'brainBuild' }, async (ctx) => {
  const { body } = ctx;
  const p = brainWriterOf(ctx);
  return brainWrite(async () => ({
    success: true as const,
    ...(await writeCallSource({ userId: p.userId, workspaceId: p.workspaceId, callId: body.callId, fileName: body.fileName, file: body.file })),
  }));
});

/** POST /vespaSearch/claw/brain/source/chat: a note Ask AI saved from a chat, which the person approved. */
export const clawBrainChatSource = controller(api.vespaSearch.claw.brainChatSource, { ...brainChatNoteWrite, rateLimit: 'brainBuild' }, async (ctx) => {
  const { body } = ctx;
  const p = brainWriterOf(ctx);
  return brainWrite(async () => ({
    success: true as const,
    ...(await writeChatSource({ userId: p.userId, workspaceId: p.workspaceId, fileName: body.fileName, file: body.file })),
  }));
});

/** POST /vespaSearch/claw/brain/page */
export const clawBrainPageWrite = controller(api.vespaSearch.claw.brainPageWrite, { ...brainFileWrite, rateLimit: 'brainBuild' }, async (ctx) => {
  const { body } = ctx;
  const digests = ctx.derived?.fields;
  const p = brainWriterOf(ctx);
  const [digest] = digestsIn(digests?.slug?.brainRefs);
  if (!digest) throw new ContractError(400, { error: 'slug must be lowercase letters, digits and hyphens' });
  return brainWrite(async () => ({
    success: true as const,
    ...(await writePage({
      userId: p.userId,
      workspaceId: p.workspaceId,
      digest,
      slug: body.slug,
      type: body.type,
      file: body.file,
      title: body.title,
      oneLiner: body.oneLiner,
      people: digests?.people?.nameDigests ?? [],
      owner: { digest: digests?.owner?.nameDigests?.[0] ?? '', name: body.owner },
      fields: {
        ...body.fields,
        partOf: digestsIn(digests?.partOf?.brainRefs)[0] ?? '',
        affects: digestsIn(digests?.affects?.brainRefs),
        causedBy: digestsIn(digests?.causedBy?.brainRefs),
        supersedes: digestsIn(digests?.supersedes?.brainRefs),
        links: digestsIn(digests?.links?.brainRefs),
      },
      ...(body.baseVersion !== undefined ? { baseVersion: body.baseVersion } : {}),
    })),
  }));
});

/** POST /vespaSearch/claw/brain/file/read: a page or task as saved, with its version, to change it. */
export const clawBrainFileRead = controller(api.vespaSearch.claw.brainFileRead, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const p = brainWriterOf(ctx);
  return brainWrite(async () => ({ success: true as const, ...(await readBrainFile(p.userId, p.workspaceId, ctx.derived?.fields.id?.brainRefs?.[0] ?? '')) }));
});

/** POST /vespaSearch/claw/brain/pages/versions */
export const clawBrainPageVersions = controller(api.vespaSearch.claw.brainPageVersions, { ...brainAsk, rateLimit: 'brainBuild' }, async (ctx) => {
  const p = brainWriterOf(ctx);
  return { success: true as const, pages: await pageVersions(p.userId, p.workspaceId, (ctx.derived?.fields.pages?.brainRefs ?? []).slice(0, 200)) };
});

