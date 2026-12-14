import { Prisma } from '@prisma/client';
import type { DatabaseClient } from '@/database/client';
import { TicketPriority, TicketStatusV2, type DeskMetricsDateBasis } from '@xyne/shared';
import { formEntityValueTextHash } from '@/utils/formEntityValueHash';
import { rawQuery, type RawNumber, type TableName } from './base';

/**
 * Desk metrics, raw half: the SQL and nothing else. Every statement here returns numbers alone
 * (counts, averages, epoch milliseconds, positions into arrays passed in); labels, names and
 * ticket fields are read with plain queries by database/repositories/deskMetricsRepository.ts,
 * which joins them back by position.
 */

/** Anything that can run the desk SQL: the read replica or the primary. */
export type DeskMetricsDb = Pick<ReturnType<typeof DatabaseClient.getInstance>, '$queryRaw'>;

/**
 * Text form of a form_entity_values row's non-text scalar column: option/ticket/doc ids as
 * stored, numbers and booleans as JSON text, dates as ISO (what the old JSON column held).
 */
const scalarFieldValueSql = Prisma.sql`COALESCE(
  fev."plainValue",
  fev."numberValue"::text,
  fev."boolValue"::text,
  to_char(fev."dateValue", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)`;

/** Every table the raw window/aggregate SQL in this file reads, across all metric kinds. */
export const DESK_METRICS_TABLES: TableName[] = [
  'Ticket',
  'TicketActivity',
  'User',
  'Tag',
  'GlobalField',
  'FormFields',
  'FormEntityValues',
  'TicketReferenceMapping',
];

/**
 * Desk metrics — computed from ticket_activities (scoped by the denormalized
 * channelId + timestamp index). Tickets are only PK-joined for display
 * attributes (xyneId, title, current stage) and the stageCounts snapshot.
 *
 * Forward-only by design: TICKET_CREATED / EMAIL_SENT / CSAT_RECEIVED exist
 * since the desk-metrics deploy, so older ranges report partial data.
 *
 * Stage-change activities exist in two shapes and both must be matched:
 *  - manual UI moves:   activityType STATUS,     value {field:'stageName', oldValue, newValue}
 *  - server-side moves: activityType STAGE_NAME, value {field:'stageName', oldValue, newValue, source}
 *
 * FRT stop is controlled by frtStageNames (string[]). Use the sentinel
 * "__emailReply" in the array to include email-reply arm (default when empty).
 */

/** A stage-change row in either shape above; `ta` is ticket_activities. */
const STAGE_CHANGE = Prisma.sql`(
  (ta."activityType" = 'STATUS' AND ta.value->>'field' = 'stageName') OR ta."activityType" = 'STAGE_NAME'
)`;


const activeTicketFilter = (assigneeIds: string[] = []): Prisma.Sql => {
  const assigneeCondition =
    assigneeIds.length > 0
      ? Prisma.sql`AND t."assignedTo" IN (${Prisma.join(assigneeIds)})`
      : Prisma.sql``;

  return Prisma.sql`AND EXISTS (
    SELECT 1
    FROM "public"."tickets" t
    WHERE t.id = ta."ticketId"
      AND t."isArchived" = false
      ${assigneeCondition}
  )`;
};

/** The filters one metrics run is computed for, plus its range and the desk's resolving stages. */
export interface DeskMetricsSqlInput {
  channelId: string;
  dateBasis?: DeskMetricsDateBasis;
  frtStageNames: string[];
  assigneeIds: string[];
  stageNames: string[];
  priorities: TicketPriority[];
  userGroupIds: string[];
  tagValues: string[];
  aiCategories?: string[];
  aiSubCategories?: string[];
  customFieldFilter?: {
    keys: string[];
    perKeyFilters?: Record<string, { values?: string[]; textTerms?: string[] }>;
  };
  gte: Date;
  lte: Date;
  /** Board stages whose default status is Completed: entering one resolves a ticket. */
  resolvedStageNames: string[];
}

/** Compiled SQL fragments for one run, produced once by buildDeskMetricsSql. */
export interface DeskMetricsSql {
  channelId: string;
  gte: Date;
  lte: Date;
  assigneeIds: string[];
  cohortCte: Prisma.Sql;
  frtStop: Prisma.Sql;
  resolvedAtSql: Prisma.Sql;
  latestResolutionSql: Prisma.Sql;
  resolvedPredicate: Prisma.Sql;
  reopenedSql: Prisma.Sql;
  ticketScopeExists: Prisma.Sql;
}

/** Builds the run's SQL fragments. Runs nothing. */
export function buildDeskMetricsSql(params: DeskMetricsSqlInput): DeskMetricsSql {
  const {
    channelId,
    frtStageNames,
    assigneeIds,
    stageNames,
    priorities,
    userGroupIds,
    tagValues,
    customFieldFilter,
    gte,
    lte,
    resolvedStageNames,
  } = params;
  const aiCategories = params.aiCategories ?? [];
  const aiSubCategories = params.aiSubCategories ?? [];

  // "__emailReply" sentinel: include email-reply arm in FRT stop.
  // When frtStageNames is empty (legacy), treat as email-only (backward compat).
  const includeEmailReply = frtStageNames.length === 0 || frtStageNames.includes('__emailReply');
  const frtStopStageNames = frtStageNames.filter((name) => name !== '__emailReply');

  const stageEntryPredicate = (names: string[]): Prisma.Sql =>
    Prisma.sql`(${STAGE_CHANGE} AND ta.value->>'newValue' IN (${Prisma.join(names)}))`;

  // Older UI status changes were saved without `field`.
  const statusV2Change = Prisma.sql`(
    ta."activityType" = 'STATUS'
    AND (ta.value->>'field' = 'statusV2' OR ta.value->>'field' IS NULL)
  )`;

  const frtStopSql = (): Prisma.Sql => {
    const emailArm = Prisma.sql`
      (SELECT MIN(ta."timestamp") FROM "public"."ticket_activities" ta
        WHERE ta."ticketId" = c."ticketId" AND ta."activityType" = 'EMAIL_SENT'
          AND ta."timestamp" > c.created_at)`;
    if (!includeEmailReply && frtStopStageNames.length === 0)
      return Prisma.sql`NULL::timestamptz`;
    if (!includeEmailReply) {
      return Prisma.sql`
        (SELECT MIN(ta."timestamp") FROM "public"."ticket_activities" ta
          WHERE ta."ticketId" = c."ticketId" AND ${stageEntryPredicate(frtStopStageNames)}
            AND ta."timestamp" > c.created_at)`;
    }
    if (frtStopStageNames.length === 0) return emailArm;
    return Prisma.sql`LEAST(${emailArm},
      (SELECT MIN(ta."timestamp") FROM "public"."ticket_activities" ta
        WHERE ta."ticketId" = c."ticketId" AND ${stageEntryPredicate(frtStopStageNames)}
          AND ta."timestamp" > c.created_at))`;
  };

  const resolvedPredicate = ((): Prisma.Sql => {
    const statusArm = Prisma.sql`(${statusV2Change} AND ta.value->>'newValue' = ${TicketStatusV2.COMPLETED})`;
    if (resolvedStageNames.length === 0) return statusArm;
    return Prisma.sql`(${statusArm} OR ${stageEntryPredicate(resolvedStageNames)})`;
  })();

  // From range start, so an older ticket reopened in range doesn't count a pre-range resolution.
  // Created-in-range tickets can't resolve before gte, so their value is unchanged.
  const resolutionWhere = Prisma.sql`ta."ticketId" = c."ticketId" AND ${resolvedPredicate}
    AND ta."timestamp" >= ${gte}`;
  const resolvedAtSql = Prisma.sql`
    (SELECT MAX(ta."timestamp") FROM "public"."ticket_activities" ta WHERE ${resolutionWhere})`;
  // That same latest resolving change as one row: when, who, and whether an automation made it.
  const latestResolutionSql = Prisma.sql`
    SELECT ta."timestamp" AS resolved_at, ta."updatedBy" AS resolved_by,
      COALESCE(ta.value->>'isAutomation' = 'true' OR ta.value->>'source' = 'AUTOMATION', false)
        AS resolved_by_automation
    FROM "public"."ticket_activities" ta WHERE ${resolutionWhere}
    ORDER BY ta."timestamp" DESC, ta.id DESC LIMIT 1`;

  const reopenedPredicate = Prisma.sql`(
    ${statusV2Change}
    AND ta.value->>'oldValue' = ${TicketStatusV2.COMPLETED}
    AND ta.value->>'newValue' IN (${Prisma.join([
      TicketStatusV2.TODO,
      TicketStatusV2.STARTED,
      TicketStatusV2.PAUSED,
    ])})
  )`;
  const reopenedSql = Prisma.sql`EXISTS (
    SELECT 1
    FROM "public"."ticket_activities" ta
    WHERE ta."ticketId" = c."ticketId"
      AND ta."timestamp" >= ${gte} AND ta."timestamp" <= ${lte}
      AND ${reopenedPredicate}
  )`;

  // Ticket scope filters (non-archived, attributes, custom fields, tags) for either cohort.
  let customFieldExists: Prisma.Sql = Prisma.sql``;
  if (customFieldFilter && customFieldFilter.keys.length > 0) {
    // One EXISTS per field, AND'd together — values within a field are OR'd, different fields are AND'd
    const perKeyExists: Prisma.Sql[] = [];
    for (const key of customFieldFilter.keys) {
      const kf = customFieldFilter.perKeyFilters?.[key];
      const hasValues = kf?.values && kf.values.length > 0;
      const hasTerms = kf?.textTerms && kf.textTerms.length > 0;
      const fieldNameMatch = Prisma.sql`COALESCE(gf."fieldName", ff."fieldName") = ${key}`;
      let valueCondition: Prisma.Sql | undefined;
      if (hasTerms) {
        // Text fields match a whole value, ignoring case and surrounding spaces, through
        // textHash — the same rule the ticket list filters with.
        const hashes = [...new Set(kf!.textTerms!.map((term) => formEntityValueTextHash(term)))];
        valueCondition = Prisma.sql`fev."textHash" IN (${Prisma.join(hashes)})`;
      } else if (hasValues) {
        const values = kf!.values!;
        const hashes = [...new Set(values.map((value) => formEntityValueTextHash(value)))];
        valueCondition = Prisma.sql`(
          ${scalarFieldValueSql} IN (${Prisma.join(values)})
          OR fev."textHash" IN (${Prisma.join(hashes)})
          OR EXISTS (
            SELECT 1 FROM "public"."form_entity_value_items" fevi
            WHERE fevi."valueId" = fev.id AND fevi.item IN (${Prisma.join(values)})
          )
        )`;
      }
      perKeyExists.push(Prisma.sql`AND EXISTS (
        SELECT 1 FROM "public"."form_entity_values" fev
        LEFT JOIN "public"."global_fields" gf ON gf.id = fev."fieldId"
        LEFT JOIN "public"."form_fields" ff ON ff.id = fev."fieldId"
        WHERE fev."entityId" = ta."ticketId"
          AND fev."entityType" = 'TICKET'
          AND ${fieldNameMatch}
          ${valueCondition !== undefined ? Prisma.sql`AND (${valueCondition})` : Prisma.sql``}
      )`);
    }
    if (perKeyExists.length > 0) {
      customFieldExists = perKeyExists.reduce((acc, c) => Prisma.sql`${acc} ${c}`);
    }
  }

  // Tag filter: parse "category:tag" composite values (format used by GeneratedTagsSubmenu)
  const tagPairs = tagValues
    .map(v => { const i = v.indexOf(':'); return i === -1 ? null : { cat: v.slice(0, i), tag: v.slice(i + 1) }; })
    .filter((p): p is { cat: string; tag: string } => p !== null);

  // Tags are read from the ticket's own 'desk-ticket' rows: the mirror of its latest
  // email's tags that syncTicketTagsForConversation keeps up to date.
  const tagExists: Prisma.Sql =
    tagPairs.length > 0
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM non_zero.tags tg
          WHERE tg."sourceId" = ta."ticketId" AND tg."sourceType" = 'desk-ticket' AND tg."isDeleted" = false
            AND (${tagPairs
              .map(p => Prisma.sql`(tg."tagCategory" = ${p.cat} AND tg.tag = ${p.tag})`)
              .reduce((acc, cur) => Prisma.sql`${acc} OR ${cur}`)})
        )`
      : Prisma.sql``;

  const ticketAttributeConditions: Prisma.Sql[] = [];
  if (stageNames.length > 0) {
    ticketAttributeConditions.push(
      Prisma.sql`filter_ticket."stageName" IN (${Prisma.join(stageNames)})`
    );
  }
  if (priorities.length > 0) {
    ticketAttributeConditions.push(
      Prisma.sql`filter_ticket.priority IN (${Prisma.join(priorities)})`
    );
  }
  if (userGroupIds.length > 0) {
    ticketAttributeConditions.push(
      Prisma.sql`filter_ticket."userGroupId" IN (${Prisma.join(userGroupIds)})`
    );
  }
  if (aiCategories.length > 0) {
    ticketAttributeConditions.push(
      Prisma.sql`filter_ticket."aiCategory" IN (${Prisma.join(aiCategories)})`
    );
  }
  if (aiSubCategories.length > 0) {
    ticketAttributeConditions.push(
      Prisma.sql`filter_ticket."aiSubCategory" IN (${Prisma.join(aiSubCategories)})`
    );
  }
  const ticketAttributeExists =
    ticketAttributeConditions.length > 0
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM "public"."tickets" filter_ticket
          WHERE filter_ticket.id = ta."ticketId"
            AND ${ticketAttributeConditions.reduce(
              (condition, next) => Prisma.sql`${condition} AND ${next}`
            )}
        )`
      : Prisma.sql``;
  const ticketScopeExists = Prisma.sql`${activeTicketFilter(
    assigneeIds
  )} ${ticketAttributeExists} ${customFieldExists} ${tagExists}`;

  // Active: tickets created in range, plus older ones whose stage or status changed in it
  // (STATUS rows are only ever stage/status moves). No-op moves logged by automations and
  // stage-reconstruction repairs (stamped with the run time) don't count. Scope filters run
  // once per ticket, after DISTINCT. Tickets without TICKET_CREATED use tickets.createdAt.
  const cohortCte =
    params.dateBasis === 'active'
      ? Prisma.sql`
    cohort AS (
      SELECT r."ticketId", COALESCE(tc.created_at, t."createdAt") AS created_at,
        tc.created_at IS NOT NULL AS tracked
      FROM (
        SELECT ta."ticketId"
        FROM (
          SELECT DISTINCT ta."ticketId"
          FROM "public"."ticket_activities" ta
          WHERE ta."channelId" = ${channelId}
            AND ta."activityType" IN ('TICKET_CREATED', 'STAGE_NAME', 'STATUS')
            AND ta."timestamp" >= ${gte} AND ta."timestamp" <= ${lte}
            AND (
              ta."activityType" = 'TICKET_CREATED'
              OR (
                ta.value->>'oldValue' IS DISTINCT FROM ta.value->>'newValue'
                AND ta.value->>'source' IS DISTINCT FROM 'STAGE_RECONSTRUCTION'
              )
            )
        ) ta
        WHERE true ${ticketScopeExists}
      ) r
      JOIN "public"."tickets" t ON t.id = r."ticketId"
      LEFT JOIN LATERAL (
        SELECT MIN(ta."timestamp") AS created_at
        FROM "public"."ticket_activities" ta
        WHERE ta."ticketId" = r."ticketId" AND ta."activityType" = 'TICKET_CREATED'
      ) tc ON true
    )`
      : Prisma.sql`
    cohort AS (
      SELECT ta."ticketId", ta."timestamp" AS created_at
      FROM "public"."ticket_activities" ta
      WHERE ta."channelId" = ${channelId}
        AND ta."activityType" = 'TICKET_CREATED'
        AND ta."timestamp" >= ${gte} AND ta."timestamp" <= ${lte}
        ${ticketScopeExists}
    )`;

  // Tickets without TICKET_CREATED may have replies from before EMAIL_SENT was recorded, so
  // their first recorded reply isn't their first response. Stage moves were logged before that.
  const frtStop =
    params.dateBasis === 'active' && includeEmailReply
      ? Prisma.sql`CASE WHEN c.tracked THEN ${frtStopSql()} END`
      : frtStopSql();

  return {
    channelId,
    gte,
    lte,
    assigneeIds,
    cohortCte,
    frtStop,
    resolvedAtSql,
    latestResolutionSql,
    resolvedPredicate,
    reopenedSql,
    ticketScopeExists,
  };
}

/**
 * The only raw SQL runner here. Every statement returns numbers alone, and anything else throws
 * (rawQuery checks it too).
 */
async function deskNumbers<K extends string>(
  db: DeskMetricsDb,
  reason: string,
  sql: Prisma.Sql,
): Promise<Array<Record<K, number | null>>> {
  const rows = await rawQuery(DESK_METRICS_TABLES, `desk metrics: ${reason}; returns numbers only`, () =>
    db.$queryRaw<Array<{ [column: string]: RawNumber }>>(sql),
  );
  return rows.map((row) => {
    const out: Record<string, number | null> = {};
    for (const [key, value] of Object.entries(row)) {
      if (value === null || typeof value === 'number') out[key] = value;
      else if (typeof value === 'bigint') out[key] = Number(value);
      else throw new Error(`desk metrics raw SQL returned a non-number in "${key}"`);
    }
    return out as Record<K, number | null>;
  });
}

/** The given ticket ids, numbered from 1, so the SQL can name a ticket by its position. */
const deskTicketsCte = (ticketIds: string[]): Prisma.Sql =>
  Prisma.sql`desk_tickets AS (
    SELECT * FROM unnest(${ticketIds}::text[]) WITH ORDINALITY AS d(id, pos)
  )`;

/** The cohort's rows, in the SQL's order and multiplicity, as positions into `ticketIds`. */
export async function deskCohortPositions(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
  ticketIds: string[],
): Promise<Array<number | null>> {
  if (ticketIds.length === 0) return [];
  const rows = await deskNumbers<'pos'>(
    db,
    'cohort rows as positions into the desk tickets',
    Prisma.sql`
      WITH ${sql.cohortCte},
      ${deskTicketsCte(ticketIds)}
      SELECT d.pos::int AS pos
      FROM cohort c
      LEFT JOIN desk_tickets d ON d.id = c."ticketId"
    `,
  );
  return rows.map((r) => r.pos);
}

export async function deskFrtRtAggregates(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
): Promise<{ opened: number; avgFrt: number | null; responded: number; avgRt: number | null; resolved: number }> {
  const rows = await deskNumbers<'opened' | 'avg_frt' | 'responded' | 'avg_rt' | 'resolved'>(
    db,
    'first-response and resolution aggregates',
    Prisma.sql`
      WITH ${sql.cohortCte},
      per_ticket AS (
        SELECT c.created_at, ${sql.frtStop} AS stop_at, ${sql.resolvedAtSql} AS resolved_at
        FROM cohort c
      )
      SELECT
        COUNT(*)::int AS opened,
        AVG(EXTRACT(EPOCH FROM (stop_at - created_at)))
          FILTER (WHERE stop_at IS NOT NULL AND stop_at >= created_at)::float AS avg_frt,
        COUNT(*) FILTER (WHERE stop_at IS NOT NULL AND stop_at >= created_at)::int AS responded,
        AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)))
          FILTER (WHERE resolved_at IS NOT NULL AND resolved_at >= created_at)::float AS avg_rt,
        COUNT(*) FILTER (WHERE resolved_at IS NOT NULL AND resolved_at >= created_at)::int AS resolved
      FROM per_ticket
    `,
  );
  const r = rows[0];
  return {
    opened: r?.opened ?? 0,
    avgFrt: r?.avg_frt ?? null,
    responded: r?.responded ?? 0,
    avgRt: r?.avg_rt ?? null,
    resolved: r?.resolved ?? 0,
  };
}

export type DeskTicketTimes = Record<
  'pos' | 'created_ms' | 'frt_seconds' | 'rt_seconds' | 'resolved_ms' | 'resolver_pos' | 'resolved_by_automation',
  number | null
>;

/**
 * One row per cohort ticket, newest first: its position in `ticketIds`, its times, and who made
 * its latest resolving change as a position in `resolverIds`.
 */
export function deskTicketTimes(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
  ticketIds: string[],
  resolverIds: string[],
  limit?: number,
): Promise<DeskTicketTimes[]> {
  // The dashboard takes every cohort row; the agent surface caps it, because
  // each row carries custom fields and tags and would swamp a context window.
  const limitSql = limit ? Prisma.sql` LIMIT ${limit}` : Prisma.sql``;
  return deskNumbers(
    db,
    'per-ticket first-response and resolution times, by position',
    Prisma.sql`
      WITH ${sql.cohortCte},
      ${deskTicketsCte(ticketIds)}
      SELECT
        d.pos::int AS pos,
        (EXTRACT(EPOCH FROM c.created_at) * 1000)::float8 AS created_ms,
        EXTRACT(EPOCH FROM (${sql.frtStop} - c.created_at))::float AS frt_seconds,
        EXTRACT(EPOCH FROM (ra.resolved_at - c.created_at))::float AS rt_seconds,
        (EXTRACT(EPOCH FROM ra.resolved_at) * 1000)::float8 AS resolved_ms,
        array_position(${resolverIds.length > 0 ? resolverIds : ['']}::text[], ra.resolved_by)::int AS resolver_pos,
        ra.resolved_by_automation::int AS resolved_by_automation
      FROM cohort c
      LEFT JOIN desk_tickets d ON d.id = c."ticketId"
      -- One lookup per row for the latest resolving change, behind RT, Resolved At and Resolved By.
      LEFT JOIN LATERAL (${sql.latestResolutionSql}) ra ON true
      ORDER BY c.created_at DESC${limitSql}
    `,
  );
}

/** Email replies sent in range, under the run's ticket filters. */
export async function deskEmailRepliesCount(db: DeskMetricsDb, sql: DeskMetricsSql): Promise<number> {
  const rows = await deskNumbers<'count'>(
    db,
    'email replies in range',
    Prisma.sql`
      SELECT COUNT(*)::int AS count
      FROM "public"."ticket_activities" ta
      WHERE ta."channelId" = ${sql.channelId}
        AND ta."activityType" = 'EMAIL_SENT'
        AND ta."timestamp" >= ${sql.gte} AND ta."timestamp" <= ${sql.lte}
        ${sql.ticketScopeExists}
    `,
  );
  return rows[0]?.count ?? 0;
}

export async function deskCsatStats(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
): Promise<{ avgScore: number | null; scoredResponses: number; good: number; bad: number }> {
  const rows = await deskNumbers<'avg_score' | 'scored_responses' | 'good' | 'bad'>(
    db,
    'csat in range',
    Prisma.sql`
      SELECT
        AVG(NULLIF(ta.value->>'score', '')::numeric)::float AS avg_score,
        COUNT(NULLIF(ta.value->>'score', ''))::int AS scored_responses,
        COUNT(*) FILTER (WHERE ta.value->>'rating' = 'GOOD')::int AS good,
        COUNT(*) FILTER (WHERE ta.value->>'rating' = 'BAD')::int AS bad
      FROM "public"."ticket_activities" ta
      WHERE ta."channelId" = ${sql.channelId}
        AND ta."activityType" = 'CSAT_RECEIVED'
        AND ta."timestamp" >= ${sql.gte} AND ta."timestamp" <= ${sql.lte}
        ${sql.ticketScopeExists}
    `,
  );
  return {
    avgScore: rows[0]?.avg_score ?? null,
    scoredResponses: rows[0]?.scored_responses ?? 0,
    good: rows[0]?.good ?? 0,
    bad: rows[0]?.bad ?? 0,
  };
}

/**
 * Tickets opened and closed per trend bucket, one count per bucket in `buckets` order: the SQL
 * matches each row to the bucket label it is given (IST hours when `hourly`, IST days otherwise).
 */
export async function deskTrendCounts(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
  buckets: string[],
  hourly: boolean,
): Promise<{ opened: number[]; closed: number[] }> {
  if (buckets.length === 0) return { opened: [], closed: [] };
  const bucketFn = hourly
    ? Prisma.sql`to_char(date_trunc('hour', (ta."timestamp" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD HH24:00')`
    : Prisma.sql`to_char(date_trunc('day',  (ta."timestamp" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD')`;
  const bucketFnR = hourly
    ? Prisma.sql`to_char(date_trunc('hour', (r.first_resolved AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD HH24:00')`
    : Prisma.sql`to_char(date_trunc('day',  (r.first_resolved AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD')`;

  const [openedRows, closedRows] = await Promise.all([
    deskNumbers<'pos' | 'count'>(
      db,
      'tickets opened per trend bucket, by position',
      Prisma.sql`
        SELECT b.pos::int AS pos, COUNT(x.day)::int AS count
        FROM unnest(${buckets}::text[]) WITH ORDINALITY AS b(day, pos)
        LEFT JOIN (
          SELECT ${bucketFn} AS day
          FROM "public"."ticket_activities" ta
          WHERE ta."channelId" = ${sql.channelId}
            AND ta."activityType" = 'TICKET_CREATED'
            AND ta."timestamp" >= ${sql.gte} AND ta."timestamp" <= ${sql.lte}
            ${sql.ticketScopeExists}
        ) x ON x.day = b.day
        GROUP BY b.pos
        ORDER BY b.pos
      `,
    ),
    deskNumbers<'pos' | 'count'>(
      db,
      'tickets closed per trend bucket, by position',
      Prisma.sql`
        SELECT b.pos::int AS pos, COUNT(x.day)::int AS count
        FROM unnest(${buckets}::text[]) WITH ORDINALITY AS b(day, pos)
        LEFT JOIN (
          SELECT ${bucketFnR} AS day
          FROM (
            SELECT ta."ticketId", MAX(ta."timestamp") AS first_resolved
            FROM "public"."ticket_activities" ta
            WHERE ta."channelId" = ${sql.channelId} AND ${sql.resolvedPredicate}
              ${sql.ticketScopeExists}
            GROUP BY ta."ticketId"
          ) r
          WHERE r.first_resolved >= ${sql.gte} AND r.first_resolved <= ${sql.lte}
        ) x ON x.day = b.day
        GROUP BY b.pos
        ORDER BY b.pos
      `,
    ),
  ]);

  const byPosition = (rows: Array<Record<'pos' | 'count', number | null>>): number[] => {
    const counts = new Map(rows.map((r) => [r.pos as number, r.count ?? 0]));
    return buckets.map((_, i) => counts.get(i + 1) ?? 0);
  };
  return { opened: byPosition(openedRows), closed: byPosition(closedRows) };
}

export type DeskAgentOwnership = Record<
  | 'pos'
  | 'assigned'
  | 'responded'
  | 'avg_frt'
  | 'resolved'
  | 'reopened'
  | 'avg_rt'
  | 'csat_avg'
  | 'csat_scored'
  | 'csat_good'
  | 'csat_bad',
  number | null
>;

/** Ownership metrics per assignee, one row per entry of `assigneeKeys` ('' = unassigned), in order. */
export function deskAgentOwnership(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
  assigneeKeys: string[],
): Promise<DeskAgentOwnership[]> {
  if (assigneeKeys.length === 0) return Promise.resolve([]);
  return deskNumbers(
    db,
    'per-assignee ownership metrics, by position',
    Prisma.sql`
      WITH ${sql.cohortCte},
      latest_csat AS (
        SELECT DISTINCT ON (ta."ticketId")
          ta."ticketId" AS ticket_id,
          NULLIF(ta.value->>'score', '')::numeric AS score,
          ta.value->>'rating' AS rating
        FROM "public"."ticket_activities" ta
        WHERE ta."ticketId" IN (SELECT "ticketId" FROM cohort)
          AND ta."activityType" = 'CSAT_RECEIVED'
        ORDER BY ta."ticketId", ta."timestamp" DESC
      ),
      per_ticket AS (
        SELECT
          COALESCE(t."assignedTo", '') AS assignee_key,
          c.created_at,
          ${sql.frtStop} AS stop_at,
          ${sql.resolvedAtSql} AS resolved_at,
          ${sql.reopenedSql} AS reopened,
          lc.score AS csat_score,
          lc.rating AS csat_rating
        FROM cohort c
        JOIN "public"."tickets" t ON t.id = c."ticketId"
        LEFT JOIN latest_csat lc ON lc.ticket_id = c."ticketId"
      ),
      labels AS (
        SELECT * FROM unnest(${assigneeKeys}::text[]) WITH ORDINALITY AS l(key, pos)
      )
      SELECT
        l.pos::int AS pos,
        COUNT(pt.created_at)::int AS assigned,
        COUNT(*) FILTER (WHERE pt.stop_at IS NOT NULL AND pt.stop_at >= pt.created_at)::int AS responded,
        AVG(EXTRACT(EPOCH FROM (pt.stop_at - pt.created_at)))
          FILTER (WHERE pt.stop_at IS NOT NULL AND pt.stop_at >= pt.created_at)::float AS avg_frt,
        COUNT(*) FILTER (WHERE pt.resolved_at IS NOT NULL AND pt.resolved_at >= pt.created_at)::int AS resolved,
        COUNT(*) FILTER (WHERE pt.reopened)::int AS reopened,
        AVG(EXTRACT(EPOCH FROM (pt.resolved_at - pt.created_at)))
          FILTER (WHERE pt.resolved_at IS NOT NULL AND pt.resolved_at >= pt.created_at)::float AS avg_rt,
        AVG(pt.csat_score)::float AS csat_avg,
        COUNT(pt.csat_score)::int AS csat_scored,
        COUNT(*) FILTER (WHERE pt.csat_rating = 'GOOD')::int AS csat_good,
        COUNT(*) FILTER (WHERE pt.csat_rating = 'BAD')::int AS csat_bad
      FROM labels l
      LEFT JOIN per_ticket pt ON pt.assignee_key = l.key
      GROUP BY l.pos
      ORDER BY l.pos
    `,
  );
}

/** Email replies in range per sender, one count per entry of `userIds`, in order. */
export async function deskAgentReplies(
  db: DeskMetricsDb,
  sql: DeskMetricsSql,
  userIds: string[],
): Promise<number[]> {
  if (userIds.length === 0) return [];
  const replyActorFilter =
    sql.assigneeIds.length > 0
      ? Prisma.sql`AND ta."updatedBy" IN (${Prisma.join(sql.assigneeIds)})`
      : Prisma.sql``;
  const rows = await deskNumbers<'pos' | 'replies'>(
    db,
    'per-sender email replies, by position',
    Prisma.sql`
      WITH labels AS (
        SELECT * FROM unnest(${userIds}::text[]) WITH ORDINALITY AS l(user_id, pos)
      ),
      replies AS (
        SELECT ta."updatedBy" AS user_id
        FROM "public"."ticket_activities" ta
        WHERE ta."channelId" = ${sql.channelId}
          AND ta."activityType" = 'EMAIL_SENT'
          AND ta."timestamp" >= ${sql.gte} AND ta."timestamp" <= ${sql.lte}
          ${replyActorFilter}
          ${sql.ticketScopeExists}
      )
      SELECT l.pos::int AS pos, COUNT(r.user_id)::int AS replies
      FROM labels l
      LEFT JOIN replies r ON r.user_id = l.user_id
      GROUP BY l.pos
      ORDER BY l.pos
    `,
  );
  const counts = new Map(rows.map((r) => [r.pos as number, r.replies ?? 0]));
  return userIds.map((_, i) => counts.get(i + 1) ?? 0);
}
