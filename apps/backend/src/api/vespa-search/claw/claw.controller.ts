import { api } from '@xyne/spec';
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
  buildPackFetch,
  buildScanCount,
  flatHitsOf,
  planPackFetches,
  searchAnswerOf,
  validateCorpusScan,
  validateEvidencePack,
  type Principal,
  type VespaRequest,
} from '@/services/vespaSearch/clawVespa';
import { searchVespa, vespaClient } from '@/services/vespaSearch';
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

function principalOf(user: { id?: string; workspaceId?: string } | undefined): Principal {
  if (!user?.id) throw new ContractError(401, { error: 'Unauthorized' });
  if (!user.workspaceId) throw new ContractError(403, { error: 'Forbidden: workspace context required' });
  return { userId: user.id, workspaceId: user.workspaceId };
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

const runVespa = (request: VespaRequest) => vespaClient.search<unknown>(request.payload, { privateQuery: true });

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

/** POST /vespaSearch/claw/areas/search: one structured search over a search area. */
export const clawAreaSearch = controller(
  api.vespaSearch.claw.areaSearch,
  { encryptAnswer: true, invalidRequest: invalidVespaRequest },
  async ({ body, user, transitCaller }) =>
    vespaAnswer(async () => {
      const principal = principalOf(user);
      const request = buildAreaSearch(body, principal);
      const shaper = answerShaper(policyFor(request.source, principal, transitCaller));
      const answer = searchAnswerOf(await runVespa(request), shaper);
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
      const [totalsRaw, ...termRaws] = await Promise.all([totals, ...termRequests].map((r) => limit(() => runVespa(r))));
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
      const censusRaws = await Promise.all(census.map((r) => limit(() => runVespa(r))));
      const terms = pack.scan.terms.map(({ index }, i) => ({
        index,
        buckets: bucketCountsOf(censusRaws[i]).filter((b) => b.count > 0),
      }));
      const { fetchList, skipped } = planPackFetches(terms);
      const termAt = new Map(pack.scan.terms.map((t) => [t.index, t.term]));
      const fetchRequests = fetchList.map((f) => buildPackFetch(pack, principal, termAt.get(f.index)!, f.bucket));
      const fetchRaws = await Promise.all(fetchRequests.map((r) => limit(() => runVespa(r))));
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
      const profile = activityProfileOf(await runVespa(buildActivityProfile(query.userId, principal)), { encrypted, dropSealed, workspaceId });
      logger.info('[clawVespa] activityProfile', { found: profile !== null });
      return { success: true as const, profile };
    }),
);
