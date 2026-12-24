import { api } from '@xyne/spec';
import pLimit from 'p-limit';
import type { z } from 'zod';
import { clawReader } from '@/api/clawReader';
import { isPublicReader } from '@/claw/publicOnly';
import { config } from '@/config/env';
import { ContractError, controller, type SealPath } from '@/framework/api';
import { answerEncryptionOn } from '@/framework/answerEncryption';
import { hasTransitCaller } from '@/middleware/decryptionMiddleware';
import type { TransitCaller } from '@/services/encryption/types';
import { checkSearchFilters } from '@/middleware/validation';
import { AppError } from '@/middleware/errorHandler';
import type { AuthenticatedUser } from '@/types/express';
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
  searchAnswerOf,
  validateCorpusScan,
  validateEvidencePack,
  type ClawHit,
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
  buildPagesByDocId,
  buildSourceRead,
  buildSourceSearch,
  folderIdOf,
  foldersOf,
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
import { vespaSearchQuerySchema } from '@/validators/vespaSearchValidator';
import { logger } from '@/utils/logger';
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

function principalOf(user: { id?: string; workspaceId?: string; publicOnly?: true } | undefined): Principal {
  if (!user?.id) throw new ContractError(401, { error: 'Unauthorized' });
  if (!user.workspaceId) throw new ContractError(403, { error: 'Forbidden: workspace context required' });
  return { userId: user.id, workspaceId: user.workspaceId, ...(isPublicReader(user) ? { publicOnly: true } : {}) };
}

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
  vespaClient.search<unknown>(request.payload, { privateQuery: true, encryptedSummaries: true, workspaceId });

/** What the answer may hold, from the deployment and the caller: see AnswerPolicy. */
const policyFor = (source: string, principal: Principal, transitCaller: TransitCaller) => ({
  source,
  encrypted: config.enc.enableDbEncryption,
  // Ciphertext goes out only when the answer step will re-encrypt it for this caller.
  dropSealed: config.enc.enableDbEncryption && !(answerEncryptionOn() && hasTransitCaller(transitCaller)),
  workspaceId: principal.workspaceId,
});

const logShape = (route: string, hits: number, shaper: { foreign: number; truncated: boolean }) =>
  logger.info(`[clawVespa] ${route}`, { hits, foreignDropped: shaper.foreign, truncated: shaper.truncated });

/**
 * The hits a public-only caller may see, by Postgres' public rows (claw/publicOnly.ts): the index
 * doesn't say that a message is for one person, or that a ticket's channel is a DM.
 */
async function publicHits(source: string, hits: ClawHit[], user: AuthenticatedUser | undefined): Promise<ClawHit[]> {
  const reader = clawReader(user);
  const ids = hits.flatMap(({ fields }) => (typeof fields['docId'] === 'string' ? [fields['docId']] : []));
  if (ids.length === 0) return [];
  const read = async (): Promise<string[]> => {
    switch (source) {
      case 'chat_message':
        return (await reader.db.message.findMany({ where: await reader.scope('message', { messageId: { in: ids }, isDeleted: false }), select: { messageId: true } })).map((m) => m.messageId);
      case 'chat_container':
        return (await reader.db.channel.findMany({ where: await reader.scope('channel', { id: { in: ids } }), select: { id: true } })).map((c) => c.id);
      case 'ticket':
        return (await reader.db.ticket.findMany({ where: await reader.scope('ticket', { id: { in: ids } }), select: { id: true } })).map((t) => t.id);
      default:
        return [];
    }
  };
  const readable = new Set(await read());
  return hits.filter(({ fields }) => readable.has(String(fields['docId'])));
}

/** POST /vespaSearch/claw/areas/search: one structured search over a search area. */
export const clawAreaSearch = controller(
  api.vespaSearch.claw.areaSearch,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const request = buildAreaSearch(body, principal);
      const shaper = answerShaper(policyFor(request.source, principal, transitCaller));
      const found = searchAnswerOf(await runVespa(request, principal.workspaceId), shaper);
      // Without totalCount, which counts the dropped hits too.
      const answer: typeof found = principal.publicOnly ? { hits: await publicHits(request.source, found.hits, user) } : found;
      logShape('areaSearch', answer.hits.length + (answer.groups?.length ?? 0), shaper);
      return { success: true as const, ...answer, ...(shaper.truncated ? { truncated: true } : {}), yql: request.yql };
    }),
);

/** POST /vespaSearch/claw/areas/corpus-scan: per-term counts over time buckets, and the scope's totals. */
export const clawCorpusScan = controller(
  api.vespaSearch.claw.corpusScan,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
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
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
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

/** GET /vespaSearch/claw/activity-profile?userId=: a workspace member's activity profile, or null. */
export const clawActivityProfile = controller(
  api.vespaSearch.claw.activityProfile,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const { encrypted, dropSealed, workspaceId } = policyFor('user', principal, transitCaller);
      const profile = activityProfileOf(await runVespa(buildActivityProfile(query.userId, principal), principal.workspaceId), { encrypted, dropSealed, workspaceId });
      logger.info('[clawVespa] activityProfile', { found: profile !== null });
      return { success: true as const, profile };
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
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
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
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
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

/** A page with the docIds of the pages linking to it. */
async function brainPageRead(docId: string, principal: BrainPrincipal, policy: ReturnType<typeof policyFor>, full: boolean) {
  const [pageRaw, linkedRaw] = await Promise.all([
    runVespa(buildPagesByDocId([docId], principal), principal.workspaceId),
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

/** POST /vespaSearch/claw/brain/search: pages (and on the first page sources), the top pages opened. */
export const clawBrainSearch = controller(
  api.vespaSearch.claw.brainSearch,
  { invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, body.scope);
      const policy = policyFor('brain_page', principal, transitCaller);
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
      const opened = (await Promise.all(toOpen.map((d) => limit(() => brainPageRead(d, principal, policy, false))))).filter(
        (r): r is BrainPageRead => r !== null,
      );
      logger.info('[clawBrain] search', { pages: pages.length, sources: sources.length, opened: opened.length, folder: folderId !== null });
      return { success: true as const, folderId, totalCount, pages, sources, opened };
    }),
);

/** GET /vespaSearch/claw/brain/page?docId=&full=: one page in full, with what links to it. */
export const clawBrainPage = controller(
  api.vespaSearch.claw.brainPage,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, query.scope);
      const read = await brainPageRead(query.docId, principal, policyFor('brain_page', principal, transitCaller), query.full === 'true');
      if (!read) throw new ContractError(404, { error: 'No such page in your brain.' });
      return { success: true as const, ...read };
    }),
);

/**
 * POST /vespaSearch/claw/brain/titles: the titles of pages by docId or slug. The pages a page refers
 * to (its links, partOf, affects …) are encrypted in its answer, so the tool reads them first and
 * names them with this.
 */
export const clawBrainTitles = controller(
  api.vespaSearch.claw.brainTitles,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, body.scope);
      const docIds = [...new Set(body.docIds)].slice(0, TITLES_MAX);
      const { pages } = pageHitsOf(await runVespa(buildPageTitles(docIds, principal), principal.workspaceId), policyFor('brain_page', principal, transitCaller));
      return { success: true as const, pages: pages.map(pageRefOf) };
    }),
);

/** GET /vespaSearch/claw/brain/source?sourceId=&from=&to=: the chunks covering those lines of one raw source. */
export const clawBrainSource = controller(
  api.vespaSearch.claw.brainSource,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = await brainPrincipalOf(user, query.scope);
      const read = sourceReadOf(
        await runVespa(buildSourceRead(query.sourceId, principal), principal.workspaceId),
        { ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}) },
        policyFor('brain_source', principal, transitCaller),
      );
      if (!read) throw new ContractError(404, { error: 'No such source in your brain.' });
      return { success: true as const, ...read };
    }),
);

/** GET /vespaSearch/claw/brain/folders: the caller's brain folders. */
export const clawBrainFolders = controller(
  api.vespaSearch.claw.brainFolders,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ query, user, transitCaller }) =>
    vespaAnswer(async () => {
      // No query string: no query object.
      const principal = await brainPrincipalOf(user, query?.scope);
      const raw = await runVespa(buildFolders(principal), principal.workspaceId);
      return { success: true as const, folders: foldersOf(raw, policyFor('brain_folder', principal, transitCaller)) };
    }),
);
