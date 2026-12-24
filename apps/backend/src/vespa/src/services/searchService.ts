import {
  parseTimeKeywords,
  formatTimeRange,
  type ParsedTimeQuery,
} from '../utils/timeKeywordParser';
import type vespaClient from '../client';
import {
  type VespaSearchResponse,
  RankProfile,
  VespaDocType,
  userSchema,
  messageSchema,
  attachmentSchema,
  channelSchema,
  ticketSchema,
  fileSchema,
  mailSchema,
  callSchema,
} from '../types';
import VespaClient from '../client/vespaClient';
import { getErrorMessage } from '../utils';
import config from '../config';
import { YqlBuilder, type SlackFilters, type TicketFilters, type FileFilters, type MeetingFilters, type MailFilters, type CallFilters } from '../utils/YqlBuilder';
import {
  filterByNativeRank,
} from '../utils/responseProcessor';
import { highlightText } from '../utils/highlight';
import { config as appConfig, superpositionDefault } from '@/config/env';
import { superpositionClient } from '@/services/superpositionClient';
import { sudoQueryService } from '@/services/hyperAnalytics/sudoQueryService';
import { db } from '@/database/client';
import { escapeYqlString } from '@/utils/yqlEscape';

/**
 * Vespa document-summary class used when the caller does not ask for a specific one.
 * `lean` returns only the fields the search UI needs, keeping payloads small.
 */
const DEFAULT_PRESENTATION_SUMMARY = 'lean';
// Gateway mode: `lean` without the hashed fields the backend refills from Postgres (vespa-core-1 document-summary hydrate).
const HYDRATE_SUMMARY = 'hydrate';

function escapeQueryForUserInput(query: string): string {
  if (!query) return query;

  // Strip leading/trailing whitespace
  const trimmed = query.trim();

  // If the entire query is only special characters with no alphanumeric content,
  // return empty string to avoid Vespa parse errors
  if (!/[a-zA-Z0-9]/.test(trimmed)) {
    return '';
  }

  return trimmed
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/!/g, '\\!')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/:/g, '\\:')
    .replace(/\*/g, '\\*')
    .replace(/\?/g, '\\?')
    .replace(/\|/g, '\\|')
    .replace(/&/g, '\\&')
    .replace(/~/g, '\\~')
    .replace(/\^/g, '\\^')
    .replace(/\$/g, '\\$')
    .replace(/'/g, "\\'");
}

/**
 * Optional debug hook: when supplied, searchVespa calls back with the actual
 * YQL string and the full Vespa request payload (including bound `@placeholder`
 * params and ranking inputs) for every Vespa hit — exact pass, fuzzy fallback
 * pass, etc. Lets the searchHandler bubble those up to callers that opted into
 * `includeDebugInfo=true` so e.g. claw-auth's kb-search/spaces-search can log
 * the exact YQL to disk for offline replay.
 */
export interface VespaSearchDebugInfo {
  stage: "exact" | "fuzzy-fallback";
  yql: string;
  vespaParams: Record<string, unknown>;
}

interface SearchOptions {
  rankProfile?: string;
  /**
   * Vector share of the hybrid score (`query(alpha)`), 0..1 — read only with the `tunable`
   * profile; every other profile ignores it and keeps 0.5. It sets w_vector/w_bm25, and 1
   * drops the lexical clause and zeroes the non-text weights, so matching and ranking are
   * vector-only.
   */
  alpha?: number;
  offset?: number;
  limit?: number;
  chunkLimit?: number;
  groupBy?: string;
  sort?: string;
  nativeRankThreshold?: number;
  workspaceId?: string;
  slack?: SlackFilters;
  ticket?: TicketFilters;
  file?: FileFilters;
  meeting?: MeetingFilters;
  mail?: MailFilters;
  call?: CallFilters;
  prefixBoostWeight?: number;
  /** Vespa document-summary class to request. Defaults to `lean` when not set. */
  presentationSummary?: string;
  captureDebug?: (info: VespaSearchDebugInfo) => void;
  // Display name(s) of scoped mention chips, highlighted as exact phrases in results (not in YQL).
  mentionHighlights?: string[];
  /**
   * The query is text the user has not sent — a composer draft. It is kept out of
   * the logs and the search analytics; the search itself is unchanged.
   */
  privateQuery?: boolean;
  /**
   * Search the query as plain text: words like "today" or "latest" stay search terms
   * instead of turning into a time filter, and a query in double quotes is not an
   * exact phrase. For prose, such as a draft, rather than a search someone typed.
   */
  literalQuery?: boolean;
}

export interface ILogger {
  info(message: string): void;
  error(message: string): void;
  warn(message: string): void;
  debug(message: string): void;
  child(options: { module: string }): ILogger;
}

interface VespaDependencies {
  logger: ILogger;
}


export class SearchService {
  private logger: ILogger;
  private vespa: vespaClient;
  private yqlBuilder: YqlBuilder;

  constructor(vespaClient: VespaClient , dependencies : VespaDependencies) {
    this.logger = dependencies.logger.child({ module: 'vespa-search' });
    this.vespa = vespaClient;
    this.yqlBuilder = new YqlBuilder();
  }

  /**
   * Search the xyne-apps catalog (`app` schema), scoped to one of the three Apps
   * views (Installed / Org / Marketplace):
   *   - 'installed'   → apps installed in the caller's workspace.
   *   - 'org'         → ORG-scoped apps owned by the caller's org.
   *   - 'marketplace' → GLOBAL apps across all orgs.
   *
   * Hybrid lexical + (for queries > 3 chars) semantic. Matches on name,
   * description, creator, and owning org name (so a cross-org marketplace app is
   * findable by its org, e.g. "Juspay" — mirroring the UI's "Created by" fallback).
   * No per-user ACL — visibility is gated by the XYNE-APPS resource permission at
   * the route. Install state is resolved from the DB (source of truth), scoped to
   * the caller's workspace via the install user's workspaceId.
   */
  async searchApps(
    query: string,
    workspaceId: string | undefined,
    opts: {
      view: 'installed' | 'org' | 'marketplace';
      orgId?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{
    results: Array<{
      docId: string;
      name: string;
      description: string;
      createdBy: string;
      orgId: string;
      orgName: string;
      scope: string;
      version: number;
      createdAt: number;
      relevance: number;
      installed: boolean;
      installedAppId: string | null;
      installedVersion: number | null;
      webhookUrl: string | null;
      botUserId: string | null;
    }>;
    total: number;
  }> {
    const limit = opts.limit ?? 50;
    const offset = opts.offset ?? 0;
    const view = opts.view;
    const searchQuery = escapeQueryForUserInput(query);
    if (!searchQuery) return { results: [], total: 0 };

    // Workspace-scoped installs (install user's workspaceId — same join as
    // installedAppsRepository.findByWorkspaceId). Drives both the Installed-view
    // corpus filter and the per-hit install state across all views.
    const myInstalls = workspaceId
      ? await db.installedApps.findMany({
          where: { user: { workspaceId } },
          select: { id: true, appId: true, userId: true, webhookUrl: true, version: true },
        })
      : [];
    const installByApp = new Map<
      string,
      { installedAppId: string; userId: string; webhookUrl: string | null; version: number }
    >();
    for (const inst of myInstalls) {
      if (!installByApp.has(inst.appId)) {
        installByApp.set(inst.appId, {
          installedAppId: inst.id,
          userId: inst.userId,
          webhookUrl: inst.webhookUrl ?? null,
          version: inst.version,
        });
      }
    }

    // Installed view with no installs → nothing to search.
    const installedAppIds = Array.from(installByApp.keys());
    if (view === 'installed' && installedAppIds.length === 0) {
      return { results: [], total: 0 };
    }

    const useSemantic = query.trim().length > 3;

    const { yql, params } = this.yqlBuilder.buildAppYql({
      view,
      orgId: opts.orgId,
      installedAppIds,
    });
    // Lexical retrieval; the embedding (passed below when useSemantic) only
    // re-ranks via closeness in the rank-profile — it does not expand the match set.

    const payload: Record<string, unknown> = {
      yql,
      query: searchQuery,
      ...params,
      hits: limit,
      offset,
      'ranking.profile': 'default_native',
      'input.query(alpha)': 0.35,
      timeout: '15s',
      'presentation.summary': DEFAULT_PRESENTATION_SUMMARY,
      ...(useSemantic ? { 'input.query(e)': 'embed(hf-embedder, @query)' } : {}),
    };

    try {
      const response = await this.vespa.search<VespaSearchResponse>(payload as any);
      const root = (response?.root ?? {}) as any;
      const total = root?.fields?.totalCount ?? 0;
      const children = (root?.children ?? []) as Array<any>;
      const hits = children
        .map((c) => ({
          docId: c?.fields?.docId ?? '',
          name: c?.fields?.name ?? '',
          description: c?.fields?.description ?? '',
          createdBy: c?.fields?.createdBy ?? '',
          orgId: c?.fields?.orgId ?? '',
          orgName: c?.fields?.orgName ?? '',
          scope: c?.fields?.scope ?? '',
          version: c?.fields?.version ?? 0,
          createdAt: c?.fields?.createdAt ?? 0,
          relevance: c?.relevance ?? 0,
        }))
        .filter((r) => r.docId);

      const results = hits.map((h) => {
        const inst = installByApp.get(h.docId);
        return {
          ...h,
          installed: !!inst,
          installedAppId: inst?.installedAppId ?? null,
          installedVersion: inst?.version ?? null,
          webhookUrl: inst?.webhookUrl ?? null,
          botUserId: inst?.userId ?? null,
        };
      });
      return { results, total };
    } catch (error) {
      this.logger.error(`App search failed: ${getErrorMessage(error)}`);
      return { results: [], total: 0 };
    }
  }

  /**
   * Generic Vespa search service
   */
  searchVespa = async (
    query: string,
    userId: string,
    app: string[],
    options: SearchOptions = {},
    searchId?: string,
  ): Promise<VespaSearchResponse> => {
    if (searchId) {
      this.logger = this.logger.child({ module : `vespa-search, ${searchId}` });

    }
    try {
      const {
        // No rank profile asked for: rank with personalization (who the searcher is and what
        // they're involved in) rather than text match alone.
        rankProfile = RankProfile.personalizedRank,
        alpha: requestedAlpha,
        offset = 0,
        limit = 20,
        chunkLimit = 6,
        groupBy = 'docType',
        sort,
        nativeRankThreshold = config.nativeRankThreshold,
        slack = {},
        ticket = {},
        file = {},
        meeting = {},
        mail = {},
        call = {},
        presentationSummary = DEFAULT_PRESENTATION_SUMMARY,
        mentionHighlights = [],
        workspaceId,
        captureDebug,
        privateQuery = false,
        literalQuery = false,
      } = options;
      // alpha belongs to `tunable` alone; every other profile searches exactly as without it.
      const alpha = rankProfile === RankProfile.tunable ? requestedAlpha : undefined;

      // Derive workspaceId from userId when not explicitly provided
      const effectiveWorkspaceId = workspaceId
        || (await db.user.findUnique({ where: { id: userId }, select: { workspaceId: true } }))?.workspaceId
        || undefined;

      // Exact-match mode: the user wrapped the whole query in double quotes (e.g. "quarterly
      // report") to match it as a strict adjacent-term phrase (grammar:"phrase" + rules.off),
      // with no fuzzy/semantic broadening. Detect on the raw query, before any keyword stripping.
      const rawTrimmedQuery = query?.trim() ?? '';
      const isExactMatch =
        !literalQuery &&
        rawTrimmedQuery.length >= 2 &&
        rawTrimmedQuery.startsWith('"') &&
        rawTrimmedQuery.endsWith('"') &&
        rawTrimmedQuery.slice(1, -1).trim().length > 0;

      // Parse time keywords from query — skipped for exact match so a quoted word like
      // "yesterday" is searched literally instead of being consumed as a time filter.
      const parsedQuery: ParsedTimeQuery = parseTimeKeywords(isExactMatch || literalQuery ? '' : query);
      const searchQuery = isExactMatch
        ? rawTrimmedQuery.slice(1, -1).trim()
        : parsedQuery.cleanedQuery || query;
      const freshnessWeight = parsedQuery.config?.freshnessWeight ?? 0.0;
      const filteringWeight = parsedQuery.config?.filteringWeight ?? 0.0;
      const timeRangeStart = parsedQuery.config?.timeRange.from ?? 0;
      const timeRangeEnd = parsedQuery.config?.timeRange.to ?? Date.now();

      if (parsedQuery.hasTimeKeyword && parsedQuery.config) {
        this.logger.info(
          `Time keyword detected: "${parsedQuery.config.keyword}" - ` +
          `FreshnessWeight: ${freshnessWeight}, FilteringWeight: ${filteringWeight}, ` +
          `Range: ${formatTimeRange(parsedQuery.config.timeRange)}`
        );
      }

      // Get schemas for the apps
      const appSchemaMap = this.yqlBuilder.getAppSchemaMapping(app);
      let allSchemas = Array.from(new Set(Object.values(appSchemaMap).flat()));
      //const isGrouped = groupBy && (app.length && app.length != 1);
      if (allSchemas.length === 0) {
        throw new Error(`No valid schemas found for apps: ${app.join(', ')}`);
      }

      // Prune the queried schemas (`from sources ...`) to those matching the requested
      // docType filters. This is result-preserving — the docType WHERE clause already
      // excludes other schemas' docs — and it lets schema-specific rank profiles
      // (e.g. `personalized` on chat_message, `semantic_ranking` on ticket) validate,
      // since Vespa rejects a rank profile missing from any queried schema.
      const docTypeToSchema: Partial<Record<VespaDocType, string>> = {
        [VespaDocType.MESSAGE]: messageSchema,
        [VespaDocType.ATTACHMENT]: attachmentSchema,
        [VespaDocType.CHANNEL]: channelSchema,
        [VespaDocType.TICKET]: ticketSchema,
        [VespaDocType.FILE]: fileSchema,
        [VespaDocType.USER]: userSchema,
        [VespaDocType.MAIL]: mailSchema,
        [VespaDocType.CALL]: callSchema,
      };
      const docTypesOf = (f: { docType?: string[] }): string[] => f?.docType ?? [];
      const requestedDocTypes = [
        ...docTypesOf(slack),
        ...docTypesOf(ticket as { docType?: string[] }),
        ...docTypesOf(file as { docType?: string[] }),
        ...docTypesOf(mail as { docType?: string[] }),
        ...docTypesOf(call as { docType?: string[] }),
      ];
      if (requestedDocTypes.length > 0) {
        const wantedSchemas = new Set(
          requestedDocTypes
            .map((t) => docTypeToSchema[t as VespaDocType])
            .filter(Boolean) as string[],
        );
        const prunedSchemas = allSchemas.filter((s) => wantedSchemas.has(s));
        if (prunedSchemas.length > 0) {
          allSchemas = prunedSchemas;
        }
      }

      // `tunable` exists only on these schemas, and Vespa rejects a profile missing from any
      // queried one — so drop the rest (e.g. chat_container on the All tab). chat_attachment
      // is left out too: nothing is indexed there.
      if (rankProfile === RankProfile.tunable) {
        const tunableSchemas = new Set<string>([messageSchema, ticketSchema, fileSchema, mailSchema]);
        const prunedSchemas = allSchemas.filter((s) => tunableSchemas.has(s));
        if (prunedSchemas.length > 0) {
          allSchemas = prunedSchemas;
        }
      }

      const queryWordCount = searchQuery?.trim().split(/\s+/).filter(Boolean).length || 0;
      // Fetch personalization weights if using personalized rank profile
      let channelWeights = {};
      let userWeights = {};
      // For mail's involvement rank terms (from/to hold email addresses)
      let personalizationUserEmail: string | undefined;

      if (rankProfile === RankProfile.personalizedRank || rankProfile === RankProfile.unifiedRank ) {
        try {
          // Read through the search (query) containers, not the document API: production serves document/v1 only on
          // the feed containers. channelWeights, userWeights and email are summary fields, so a docId lookup returns them.
          const lookup = await this.vespa.search<{ root?: { children?: { fields?: Record<string, any> }[] } }>({
            yql: `select * from sources ${userSchema} where docId contains @personalizationUserId`,
            personalizationUserId: userId,
            hits: 1,
          }, { workspaceId: effectiveWorkspaceId });
          const userDoc = lookup?.root?.children?.[0];
          channelWeights = userDoc?.fields?.channelWeights || {};
          userWeights = userDoc?.fields?.userWeights || {};
          personalizationUserEmail = userDoc?.fields?.email || undefined;
          // With the encryption gateway the user doc's email is a hash; sent as the involvement term it would be hashed
          // again and match no mail. Use the plaintext address from Postgres so the gateway hashes it once.
          if (appConfig.vespa.hydrateResultsFromDb) {
            const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
            personalizationUserEmail = user?.email || undefined;
          }
          if (!personalizationUserEmail) {
            this.logger.warn(`No email on Vespa user doc ${userId}; mail involvement rank terms skipped`);
          }
          this.logger.info(`Fetched personalization weights for user ${userId}`);
        } catch (error) {
          this.logger.warn(
            `Failed to fetch user personalization weights for user ${userId}: ${getErrorMessage(error)}. Using empty weights.`
          );
          // Continue with empty weights for graceful degradation
        }
      }

      const requestedSummary = presentationSummary?.trim() || DEFAULT_PRESENTATION_SUMMARY;
      // With the gateway, lean's hashed text is refilled from Postgres anyway, so ask Vespa only for what it alone knows.
      const summaryClass = appConfig.vespa.hydrateResultsFromDb && requestedSummary === DEFAULT_PRESENTATION_SUMMARY
        ? HYDRATE_SUMMARY : requestedSummary;
      const buildPayload = (useSemanticAnyway: boolean, wsId: string | undefined) => {
        const escapedQuery = escapeQueryForUserInput(searchQuery);
        const effectiveQuery = escapedQuery || '*';
        const { yql, params: boundParams } = this.yqlBuilder.buildYql(
          effectiveQuery,
          allSchemas,
          limit,
          app,
          groupBy,
          slack,
          ticket,
          file,
          meeting,
          userId,
          mail,
          call,
          useSemanticAnyway,
          wsId,
          sort,
          isExactMatch,
          rankProfile,
          personalizationUserEmail,
          alpha === 1,
        );

        const hasQuery = !!(searchQuery && searchQuery.trim());
        const queryLength = searchQuery?.trim().length || 0;
        const shouldEmbed = hasQuery && queryLength > 3 && useSemanticAnyway;

        return {
          yql,
          query: effectiveQuery,
          // Spread before the reserved keys below so those always win on collision; yql/query above
          // are safe since bind() names placeholders `<field>_<index>`, never a reserved key.
          ...boundParams,
          hits: limit,
          offset,
          "ranking.profile": rankProfile,
          "input.query(alpha)": alpha ?? 0.5,
          "input.query(chunk_limit)": chunkLimit,
          "input.query(query_length)": queryWordCount,
          timeout: '30s',
          ...(shouldEmbed ? { 'input.query(e)': 'embed(hf-embedder, @query)' } : {}),
          "input.query(freshness_weight)": freshnessWeight,
          "input.query(filtering_weight)": filteringWeight,
          "input.query(time_from)": timeRangeStart,
          "input.query(time_to)": timeRangeEnd,
          "ranking.listFeatures": true,
          "presentation.summary": summaryClass,
          tracelevel: 0,
          // Exact match turns off the default searchrules.sr rewriting (stopword removal + ranking
          // boosts): stripping a word like "is"/"the" mid-query silently breaks phrase adjacency.
          ...(isExactMatch ? { "rules.off": true } : {}),
          ...(rankProfile === RankProfile.tunable && alpha !== undefined && {
            "input.query(w_vector)": alpha,
            "input.query(w_bm25)": 1 - alpha,
            ...(alpha === 1 && {
              "input.query(w_prox)": 0,
              "input.query(w_time_range)": 0,
              "input.query(w_recency)": 0,
              "input.query(w_file_type_boost)": 0,
            }),
          }),
          ...((rankProfile === RankProfile.personalizedRank || rankProfile === RankProfile.unifiedRank) && {
            "input.query(channel_personalization_weights)": channelWeights,
            "input.query(user_personalization_weights)": userWeights,
            "input.query(saturation_point)": 100.0,
          }),
        };
      };

      // Execute search
      // Fetch feature flags from Superposition
      // Rank profiles that skip the vector half of retrieval. `personalized` reads no vector
      // feature, so nearestNeighbor cannot change its ranking -- it only costs a filtered-HNSW
      // traversal plus an embed call, and floods recall with zero-lexical docs that the
      // channel-affinity tier then promotes over real matches. Default [] = nothing skipped.
      const semanticDisabledRankProfiles = await superpositionClient.getObjectValue(
        'vespa_search_semantic_disabled_rank_profiles',
        superpositionDefault('vespa_search_semantic_disabled_rank_profiles', []),
        {}
      );
      const useSemanticAnyway = !(
        Array.isArray(semanticDisabledRankProfiles) &&
        semanticDisabledRankProfiles.includes(rankProfile)
      );
      const newFallbackMethod = await superpositionClient.getBooleanValue(
        'vespa_search_new_fallback_method',
        superpositionDefault('vespa_search_new_fallback_method', false),
        {}
      );
      // Passes effectiveWorkspaceId to YqlBuilder, so the top-level `workspaceId contains
      // @ws` guard bounds the `user`/`transcript` branches to the caller's workspace.
      // Those two branches carry no per-app guard of their own, so this is the only thing
      // scoping them; it defaults on and the Superposition flag exists to turn it off, not
      // to turn it on. A document ingested without a workspaceId will not match while this
      // is enabled, so the schema has to be backfilled before the results are complete.
      const enableWorkspaceFiltering = await superpositionClient.getBooleanValue(
        'enableWorkSpaceFiltering',
        superpositionDefault('enableWorkSpaceFiltering', true),
        {}
      );
      const payload = buildPayload(useSemanticAnyway, enableWorkspaceFiltering ? effectiveWorkspaceId : undefined);
      // The payload holds what the user typed: its field names are logged, not their values.
      this.logger.info(`Payload fields: ${Object.keys(payload).join(', ')}`);
      if (captureDebug) {
        captureDebug({
          stage: "exact",
          yql: payload.yql as string,
          vespaParams: payload as Record<string, unknown>,
        });
      }

      const totalStartTime = Date.now();
      const exactStartTime = Date.now();
      let response = await this.vespa.search<VespaSearchResponse>(payload, { privateQuery, workspaceId: effectiveWorkspaceId });
      // Vespa may hold hashed values (encryption gateway): refill with plaintext before anything reads or highlights it.
      // Loaded lazily: a static import closes a cycle back to services/vespaSearch, which crashes the worker at startup.
      const { hydrateHitsFromDb } = await import('@/services/vespaSearch/hydrateHits');
      await hydrateHitsFromDb(response, { query: searchQuery, mentionNames: mentionHighlights, addMissing: summaryClass === HYDRATE_SUMMARY });
      const exactDuration = Date.now() - exactStartTime;

       // Filter by nativerank if enabled
       // Skip nativeRank filtering for filter-only searches (no query text)
       // nativeRank is based on text matching - meaningless without a query
       if (nativeRankThreshold > 0 && searchQuery?.trim()) {
        const filtered = filterByNativeRank(response, nativeRankThreshold , this.logger, {
          query: searchQuery,
        });
        response = filtered.response;
      }

      // Vespa's own match count. root.children.length is WRONG for grouped queries
      // (`| all(group(...))`): its children are grouping nodes, so the count is 1 whenever a
      // group shell exists -- even with zero documents -- which makes any threshold meaningless.
      // That empty shell also carries relevance exactly 1.0, which is how it surfaces in logs.
      const exactResultCount =
        response.root?.fields?.totalCount ?? (response.root?.children?.length || 0);
      const expectedCount = limit - offset;
      this.logger.info(`Exact search returned ${exactResultCount} results, expected ${expectedCount}`);

      // Re-bold the mention name as one phrase: strip existing <hi> tags (per-token highlighting
      // fragments multi-word names) and re-apply highlightText. Rebuilt immutably.
      if (mentionHighlights.length && response.root?.children) {
        response.root.children = response.root.children.map((child) => {
          const text = (child.fields as { text?: unknown }).text;
          if (typeof text !== 'string' || !text) return child;
          const highlighted = highlightText(text.replace(/<\/?hi>/gi, ''), searchQuery ?? '', mentionHighlights);
          return { ...child, fields: { ...child.fields, text: highlighted } };
        });
      }

      
      if (appConfig.deskTicketDebug) {
        const hitIdentities = response.root?.children?.filter((child: any) =>
          !String(child.id ?? '').startsWith('group:')
        ).map((child: any) => {
          const [, , hitSchema, , hitDocId] = String(child.id ?? '').split(':');
        
          const matchFeatures = (child.fields?.matchfeatures ?? {}) as Record<string, unknown>;
          const scores = Object.fromEntries(
            Object.entries(matchFeatures).filter(([, v]) => typeof v === 'number')
          );
          return {
            docId: child.fields?.docId ?? hitDocId,
            schema: hitSchema ?? child.fields?.sddocname,
            xyneId: child.fields?.xyneId,
            threadId: child.fields?.threadId,
            relevance: child.relevance,
            scores,
          };
        }) || [];

        this.logger.info(
          `[DESK_DEBUG_SEARCH] ${JSON.stringify({
            searchId,
            userId,
            apps: app.join(','),
            rankProfile,
            hitCount: hitIdentities.length,
            hits: hitIdentities,
          })}`
        );
      }

      if (appConfig.env === 'development') {
        // Log only specific fields
        const simplifiedResults = response.root?.children?.map((child: any) => ({
          id: child.fields?.docId,
          context: child.fields?.text,
          relevanceScore: child.relevance,
          matchfeatures: child.fields?.matchfeatures,
        })) || [];

        this.logger.info(`Results: ${JSON.stringify(simplifiedResults)}`);
      }

      const totalDuration = Date.now() - totalStartTime;

      // Track search metrics to sudo-query
      sudoQueryService.identify({ id: userId });
      sudoQueryService.track('vespa_latency_metrics', {
        ts: Date.now(),
        searchId: searchId || '',
        userId,
        apps: app.join(','),
        searchQuery: privateQuery ? '' : searchQuery || '',
        queryLength: searchQuery?.trim()?.split(/\s+/)?.filter(Boolean)?.length || 0,
        rankProfile,
        useSemanticAnyway,
        useFuzzy: false,
        exactResultCount,
        expectedCount,
        fallBack: false,           // the 3-gram fuzzy fallback was removed with the *_fuzzy fields
        newFallbackMethod: newFallbackMethod,
        exactDuration,
        fallbackDuration: 0,
        totalDuration,
        hasTimeKeyword: parsedQuery.hasTimeKeyword,
      });
      return response;

    } catch (error) {
      const loggedQuery = options.privateQuery ? '(private)' : `"${query}"`;
      this.logger.error(`Error in searchVespa with query ${loggedQuery}: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  /**
   * Search for distinct ticket tags from Vespa.
   * Uses grouping to aggregate unique tag values from ticket documents.
   *
   * @param workspaceId - Workspace ID for isolation
   * @param options - Search options (projectId, boardIds, query prefix, limit)
   * @returns Array of distinct tag strings sorted alphabetically
   */
  async searchTicketTags(
    workspaceId: string,
    options: {
      projectId?: string;
      boardIds?: string[];
      query?: string;
      limit?: number;
    } = {},
  ): Promise<{ tags: string[]; total: number }> {
    const { projectId, boardIds, query, limit = 100 } = options;

    // Build WHERE conditions
    const conditions: string[] = [
      `docType contains "ticket"`,
      `workspaceId contains "${escapeYqlString(workspaceId)}"`,
    ];

    if (projectId) {
      conditions.push(`projectId contains "${escapeYqlString(projectId)}"`);
    }

    if (boardIds && boardIds.length > 0) {
      const boardConditions = boardIds.map(id => `boardId contains "${escapeYqlString(id)}"`).join(' or ');
      conditions.push(`(${boardConditions})`);
    }

    // If query is provided, filter tags that contain the search term
    // This is done post-grouping since Vespa doesn't support substring filtering on array elements in WHERE
    const queryLower = query?.trim().toLowerCase();

    // YQL with grouping on the tags array
    // Vespa automatically expands array fields in grouping, returning each unique tag value with its count
    // max() is grammar, not a bindable literal — coerce so a non-numeric limit can't inject YQL.
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 1000) : 100;
    const yql = `select * from ticket where ${conditions.join(' and ')} | all(group(tags) max(${safeLimit}) order(-count()) each(output(count())))`;

    try {
      const response = await this.vespa.search<VespaSearchResponse>({
        yql,
        hits: 0, // We only want grouping results, not individual docs
        timeout: '10s',
      } as any, { workspaceId });

      // Parse grouped results
      const tags: string[] = [];
      const root = (response?.root ?? {}) as any;
      const rootChildren = (root?.children ?? []) as Array<any>;

      // Navigate the grouping structure: group:root -> grouplist:tags -> group:string:* -> value
      for (const rootChild of rootChildren) {
        // First level: group:root:0
        if (rootChild.id?.startsWith('group:root:')) {
          const groupListChildren = rootChild.children ?? [];
          for (const groupList of groupListChildren) {
            // Second level: grouplist:tags
            if (groupList.id?.startsWith('grouplist:')) {
              const groups = groupList.children ?? [];
              for (const group of groups) {
                // Third level: group:string:tagname
                if (group.id?.startsWith('group:')) {
                  const tagValue = group.value;
                  if (typeof tagValue === 'string' && tagValue.trim()) {
                    // Apply substring filter if query provided
                    if (!queryLower || tagValue.toLowerCase().includes(queryLower)) {
                      tags.push(tagValue);
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Sort alphabetically
      tags.sort((a, b) => a.localeCompare(b));

      return { tags, total: tags.length };
    } catch (error) {
      this.logger.error(`Error searching ticket tags: ${getErrorMessage(error)}`);
      return { tags: [], total: 0 };
    }
  }

  /** Doc ids whose target field contains every query word, newest first (see MATCH_TARGETS). */
  async searchMatchIds(opts: Parameters<YqlBuilder['buildMatchIdsYql']>[0] & { limit?: number }): Promise<string[]> {
    const built = this.yqlBuilder.buildMatchIdsYql(opts);
    if (!built) return [];
    const { yql, params } = built;
    const response = await this.vespa.search<VespaSearchResponse>({
      yql,
      ...params,
      hits: opts.limit ?? 20,
      'ranking.profile': 'unranked',
      timeout: '5s',
    } as any, { workspaceId: opts.workspaceId });
    const hits: any[] = (response?.root as any)?.children ?? [];
    return hits
      .map((hit) => hit?.fields?.docId)
      .filter((id: unknown): id is string => typeof id === 'string');
  }
}
